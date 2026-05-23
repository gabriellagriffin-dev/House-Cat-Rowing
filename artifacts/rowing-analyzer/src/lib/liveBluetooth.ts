/**
 * Web Bluetooth helpers for the Live Row tab.
 *
 * Web Bluetooth is available in Chromium-based browsers (Chrome, Edge, Opera)
 * on desktop and Android. Safari/iOS does NOT expose it. This module degrades
 * gracefully when the API is missing.
 *
 * The picker is intentionally generic (acceptAllDevices) because the rowing
 * accelerometers and stroke-coach BLE protocols vary by vendor (NK SpeedCoach
 * is proprietary; generic IMU sensors expose Nordic UART or custom services).
 * Once connected, every notify characteristic on every primary service is
 * auto-subscribed so the user sees a raw stream and can identify what's what.
 */

export type BleConnectionStatus =
  | "idle"
  | "requesting"
  | "connecting"
  | "connected"
  | "disconnected"
  | "error";

export interface BlePacket {
  /** Performance-time of arrival, ms since page navigation start. */
  ts: number;
  serviceUuid: string;
  characteristicUuid: string;
  /** Raw payload bytes. */
  bytes: Uint8Array;
}

export interface BleSubscription {
  serviceUuid: string;
  characteristicUuid: string;
  unsubscribe: () => Promise<void>;
}

export interface BleConnection {
  device: BluetoothDevice;
  server: BluetoothRemoteGATTServer;
  subscriptions: BleSubscription[];
  disconnect: () => Promise<void>;
}

/** Browser feature detection. */
export function isWebBluetoothAvailable(): boolean {
  return typeof navigator !== "undefined"
    && typeof (navigator as Navigator & { bluetooth?: unknown }).bluetooth !== "undefined";
}

/** Show the OS device chooser and return the device the user picked (or throws). */
export async function pickBluetoothDevice(): Promise<BluetoothDevice> {
  if (!isWebBluetoothAvailable()) {
    throw new Error("Web Bluetooth is not supported in this browser. Use Chrome, Edge, or Opera on desktop or Android.");
  }
  // acceptAllDevices=true lets the user pair anything; we don't filter because
  // rowing-sensor BLE service UUIDs vary by vendor. optionalServices is empty
  // by default — services are enumerated after connect via getPrimaryServices.
  // To later subscribe to non-standard services, vendors must be added here.
  const device = await navigator.bluetooth.requestDevice({
    acceptAllDevices: true,
    // Common 16-bit sensor services we'll try to read where available.
    optionalServices: [
      "battery_service",
      "device_information",
      "heart_rate",
      "cycling_power",
      "cycling_speed_and_cadence",
      "running_speed_and_cadence",
      // Nordic UART (commonly used by hobby/maker IMU sensors)
      "6e400001-b5a3-f393-e0a9-e50e24dcca9e",
    ],
  });
  return device;
}

/**
 * Connect to a previously-picked device, enumerate every primary service, and
 * subscribe to every notify-capable characteristic. Each notification fires
 * onPacket with the raw payload. Returns a handle that can be disconnected.
 *
 * Note: enumeration only includes services that the page is allowed to access.
 * Services not listed in requestDevice's optionalServices array will be
 * filtered out by the browser, even if they exist on the device.
 */
export async function connectAndSubscribe(
  device: BluetoothDevice,
  onPacket: (p: BlePacket) => void,
  onDisconnect?: () => void,
): Promise<BleConnection> {
  if (!device.gatt) throw new Error("Device has no GATT server");
  const server = await device.gatt.connect();

  const handleDisconnect = () => {
    onDisconnect?.();
  };
  device.addEventListener("gattserverdisconnected", handleDisconnect);

  const services = await server.getPrimaryServices().catch(() => [] as BluetoothRemoteGATTService[]);
  const subs: BleSubscription[] = [];

  for (const svc of services) {
    const chars = await svc.getCharacteristics().catch(() => [] as BluetoothRemoteGATTCharacteristic[]);
    for (const ch of chars) {
      if (!ch.properties.notify && !ch.properties.indicate) continue;
      const handler = (e: Event) => {
        const target = e.target as BluetoothRemoteGATTCharacteristic;
        const dv = target.value;
        if (!dv) return;
        onPacket({
          ts: performance.now(),
          serviceUuid: svc.uuid,
          characteristicUuid: ch.uuid,
          bytes: new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength),
        });
      };
      try {
        await ch.startNotifications();
        ch.addEventListener("characteristicvaluechanged", handler);
        subs.push({
          serviceUuid: svc.uuid,
          characteristicUuid: ch.uuid,
          unsubscribe: async () => {
            ch.removeEventListener("characteristicvaluechanged", handler);
            try { await ch.stopNotifications(); } catch { /* device may be gone */ }
          },
        });
      } catch {
        // Some characteristics advertise notify but reject subscription;
        // skip silently — others may still work.
      }
    }
  }

  return {
    device,
    server,
    subscriptions: subs,
    disconnect: async () => {
      device.removeEventListener("gattserverdisconnected", handleDisconnect);
      for (const s of subs) { try { await s.unsubscribe(); } catch { /* */ } }
      try { server.disconnect(); } catch { /* already gone */ }
    },
  };
}

/** Render bytes as space-separated 2-digit hex (truncated to first `limit` bytes). */
export function bytesToHex(bytes: Uint8Array, limit = 12): string {
  const n = Math.min(bytes.length, limit);
  let out = "";
  for (let i = 0; i < n; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
    if (i < n - 1) out += " ";
  }
  if (bytes.length > limit) out += " …";
  return out;
}

/**
 * Best-effort parse of a notify payload as a numeric value. Tries common
 * accelerometer/IMU encodings; returns null if no obvious match.
 * Order: Float32LE (length divisible by 4) → Int16LE (length divisible by 2).
 */
export function tryParseNumeric(bytes: Uint8Array): number[] | null {
  if (bytes.length === 0) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length % 4 === 0 && bytes.length <= 16) {
    const out: number[] = [];
    for (let i = 0; i + 4 <= bytes.length; i += 4) out.push(dv.getFloat32(i, true));
    if (out.every(v => Number.isFinite(v) && Math.abs(v) < 1e6)) return out;
  }
  if (bytes.length % 2 === 0 && bytes.length <= 12) {
    const out: number[] = [];
    for (let i = 0; i + 2 <= bytes.length; i += 2) out.push(dv.getInt16(i, true));
    return out;
  }
  return null;
}
