import { Platform } from "react-native";

// ── Types ──────────────────────────────────────────────────────────────────

export type DeviceRole = "boat" | "oar" | "hrm" | "speedcoach" | "unassigned";
export type DeviceType = "witmotion" | "hrm" | "speedcoach" | "unknown";

export interface BLEDevice {
  id: string;
  name: string;
  rssi: number;
  type: DeviceType;
  role: DeviceRole;
  connected: boolean;
}

export interface SensorData {
  ax: number;
  ay: number;
  az: number;
  mag: number;
}

export interface LiveData {
  boat?: SensorData;
  oar?: SensorData;
  hr?: number;
  timestamp: number;
}

// ── UUIDs ──────────────────────────────────────────────────────────────────

export const WITMOTION_SERVICE = "0000ffe0-0000-1000-8000-00805f9b34fb";
export const WITMOTION_CHAR = "0000ffe4-0000-1000-8000-00805f9b34fb";
export const HRM_SERVICE = "0000180d-0000-1000-8000-00805f9b34fb";
export const HRM_CHAR = "00002a37-0000-1000-8000-00805f9b34fb";

// ── BLE availability ───────────────────────────────────────────────────────

export const BLE_WEB = Platform.OS === "web";

// BLE requires a native development build — not available in Expo Go or web.
// We try to load the library and catch the error if native modules are missing.
let _manager: any = null;
let _bleAvailable = false;

if (!BLE_WEB) {
  try {
    const { BleManager } = require("react-native-ble-plx");
    _manager = new BleManager();
    _bleAvailable = true;
  } catch {
    _bleAvailable = false;
  }
}

export const bleAvailable = _bleAvailable;
export const bleManager: any = _manager;

// ── Device detection ───────────────────────────────────────────────────────

export function detectDeviceType(name: string | null): DeviceType {
  if (!name) return "unknown";
  const n = name.toLowerCase();
  if (/\bwt\b|wit|imu|bwt901|jy9|jy6/.test(n)) return "witmotion";
  if (/hrm|heart|fenix|forerunner|garmin|polar|tickr/.test(n)) return "hrm";
  if (/nk\b|speedcoach|stroke.?coach/.test(n)) return "speedcoach";
  return "unknown";
}

export function defaultRole(type: DeviceType): DeviceRole {
  if (type === "hrm") return "hrm";
  if (type === "speedcoach") return "speedcoach";
  return "unassigned";
}

// ── Data parsers ───────────────────────────────────────────────────────────

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function int16(lo: number, hi: number): number {
  const v = (hi << 8) | lo;
  return v >= 0x8000 ? v - 0x10000 : v;
}

// WitMotion WT2/BWT901 11-byte accelerometer packet (type 0x61)
export function parseWitMotion(b64: string): SensorData | null {
  try {
    const b = base64ToBytes(b64);
    if (b.length < 11 || b[0] !== 0x55 || b[1] !== 0x61) return null;
    const ax = (int16(b[2], b[3]) / 32768.0) * 16;
    const ay = (int16(b[4], b[5]) / 32768.0) * 16;
    const az = (int16(b[6], b[7]) / 32768.0) * 16;
    return { ax, ay, az, mag: Math.sqrt(ax * ax + ay * ay + az * az) };
  } catch {
    return null;
  }
}

// Standard BLE Heart Rate Measurement characteristic
export function parseHRM(b64: string): number | null {
  try {
    const b = base64ToBytes(b64);
    if (!b.length) return null;
    const flags = b[0];
    const hr = flags & 0x01 ? (b[2] << 8) | b[1] : b[1];
    return hr > 0 ? hr : null;
  } catch {
    return null;
  }
}

// ── Subscription helpers ───────────────────────────────────────────────────

export type UnsubscribeFn = () => void;

export async function subscribeWitMotion(
  deviceId: string,
  onData: (data: SensorData) => void
): Promise<UnsubscribeFn> {
  if (!bleManager) return () => {};
  const device = await bleManager.connectToDevice(deviceId);
  await device.discoverAllServicesAndCharacteristics();
  const sub = device.monitorCharacteristicForService(
    WITMOTION_SERVICE,
    WITMOTION_CHAR,
    (_err: any, char: any) => {
      if (char?.value) {
        const data = parseWitMotion(char.value);
        if (data) onData(data);
      }
    }
  );
  return () => sub.remove();
}

export async function subscribeHRM(
  deviceId: string,
  onData: (hr: number) => void
): Promise<UnsubscribeFn> {
  if (!bleManager) return () => {};
  const device = await bleManager.connectToDevice(deviceId);
  await device.discoverAllServicesAndCharacteristics();
  const sub = device.monitorCharacteristicForService(
    HRM_SERVICE,
    HRM_CHAR,
    (_err: any, char: any) => {
      if (char?.value) {
        const hr = parseHRM(char.value);
        if (hr !== null) onData(hr);
      }
    }
  );
  return () => sub.remove();
}
