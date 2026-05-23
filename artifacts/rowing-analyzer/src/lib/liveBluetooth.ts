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

/**
 * Broad list of BLE services we ask the browser to grant access to after the
 * user picks a device. Web Bluetooth requires *every* service the page wants
 * to read to be whitelisted up-front — there is no "all services" wildcard —
 * so we enumerate every standard 16-bit assigned service plus the vendor
 * service UUIDs most commonly used by fitness / IMU / maker sensors.
 *
 * If a user reports a connected device with zero readable channels, add the
 * device's service UUID to this list.
 */
const COMMON_BLE_SERVICES: BluetoothServiceUUID[] = [
  // Standard 16-bit GATT services (Bluetooth SIG assigned numbers)
  "generic_access", "generic_attribute",
  "immediate_alert", "link_loss", "tx_power", "current_time",
  "reference_time_update", "next_dst_change", "glucose", "health_thermometer",
  "device_information", "heart_rate", "phone_alert_status", "battery_service",
  "blood_pressure", "alert_notification", "human_interface_device", "scan_parameters",
  "running_speed_and_cadence", "automation_io", "cycling_speed_and_cadence",
  "cycling_power", "location_and_navigation", "environmental_sensing",
  "body_composition", "user_data", "weight_scale", "bond_management",
  "continuous_glucose_monitoring", "internet_protocol_support",
  "indoor_positioning", "pulse_oximeter", "http_proxy", "transport_discovery",
  "object_transfer", "fitness_machine", "mesh_provisioning", "mesh_proxy",
  "reconnection_configuration",
  // Common vendor / maker / fitness sensor service UUIDs (lowercase)
  "6e400001-b5a3-f393-e0a9-e50e24dcca9e", // Nordic UART (NUS) — many hobby IMUs
  "00001530-1212-efde-1523-785feabcd123", // Nordic DFU
  "0000fee0-0000-1000-8000-00805f9b34fb", // Xiaomi / Mi Band
  "0000fee1-0000-1000-8000-00805f9b34fb", // Xiaomi auth
  "0000fef5-0000-1000-8000-00805f9b34fb", // Dialog / common DFU
  "0000feaa-0000-1000-8000-00805f9b34fb", // Eddystone
  "f000aa80-0451-4000-b000-000000000000", // TI SensorTag movement (IMU)
  "f000aa00-0451-4000-b000-000000000000", // TI SensorTag IR temp
  "f000aa20-0451-4000-b000-000000000000", // TI SensorTag humidity
  "f000aa40-0451-4000-b000-000000000000", // TI SensorTag barometer
  "f000aa70-0451-4000-b000-000000000000", // TI SensorTag luxometer
  "0000180d-0000-1000-8000-00805f9b34fb", // Heart Rate (long form)
  "0000180f-0000-1000-8000-00805f9b34fb", // Battery (long form)
  "0000fb00-0000-1000-8000-00805f9b34fb", // Polar PMD / measurement
  "fb005c80-02e7-f387-1cad-8acd2d8df0c8", // Polar H10 / Verity measurement
  "34802252-7185-4d5d-b431-630e7050e8f0", // Movesense data service
  "a05b9d31-0001-4ed3-b91d-2c93b04a3aa3", // Movesense control
  "0000fff0-0000-1000-8000-00805f9b34fb", // Generic vendor (common in IMUs)
  "0000ffe0-0000-1000-8000-00805f9b34fb", // HM-10 / generic BLE serial
  "0000ffe5-0000-1000-8000-00805f9b34fb", // HM-10 alt
  "713d0000-503e-4c75-ba94-3148f18d941e", // RedBearLab serial
  "569a1101-b87f-490c-92cb-11ba5ea5167c", // Lightblue Bean
  "1bc5d5a5-0200-2456-b3f1-f4172e1e6c97", // Generic IMU sensor
];

/** Show the OS device chooser and return the device the user picked (or throws). */
export async function pickBluetoothDevice(): Promise<BluetoothDevice> {
  if (!isWebBluetoothAvailable()) {
    throw new Error("Web Bluetooth is not supported in this browser. Use Chrome, Edge, or Opera on desktop or Android.");
  }
  // acceptAllDevices=true so the chooser shows every nearby device; we then
  // request access to a broad set of services so most sensors expose readable
  // channels. Services not on this list cannot be enumerated by the page even
  // after connect — that's a browser security constraint, not a bug.
  const device = await navigator.bluetooth.requestDevice({
    acceptAllDevices: true,
    optionalServices: COMMON_BLE_SERVICES,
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
  let notifyCapableSeen = 0;

  for (const svc of services) {
    const chars = await svc.getCharacteristics().catch(() => [] as BluetoothRemoteGATTCharacteristic[]);
    for (const ch of chars) {
      if (!ch.properties.notify && !ch.properties.indicate) continue;
      notifyCapableSeen++;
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

  // If the device exposed no services we're allowed to read, or none that
  // notify, surface a clear error instead of silently sitting on a dead link.
  if (subs.length === 0) {
    try { server.disconnect(); } catch { /* */ }
    device.removeEventListener("gattserverdisconnected", handleDisconnect);
    if (services.length === 0) {
      throw new Error(
        "Connected, but this device exposes no services we're allowed to read. "
        + "Web Bluetooth restricts access to a whitelist — share the device model "
        + "so we can add its service UUID.",
      );
    }
    if (notifyCapableSeen === 0) {
      throw new Error(
        `Connected (${services.length} service(s) visible), but none of them stream `
        + "data via notifications. This device likely needs a vendor-specific command "
        + "to start streaming — share the device model so we can wire it up.",
      );
    }
    throw new Error(
      "Connected, but every notify channel refused to start. Try repairing the device.",
    );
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
