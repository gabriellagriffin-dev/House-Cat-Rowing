import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Bluetooth, Circle, Play, Square, Trash2, X, AlertTriangle, Activity } from "lucide-react";
import type { BoatConfig } from "../pages/Analyzer";
import {
  isWebBluetoothAvailable,
  pickBluetoothDevice,
  connectAndSubscribe,
  bytesToHex,
  tryParseNumeric,
  type BleConnection,
  type BlePacket,
} from "../lib/liveBluetooth";

type SlotKind = "boat" | "stroke-coach" | "oar";

interface DeviceSlot {
  id: string;
  kind: SlotKind;
  label: string;
  hint: string;
}

interface SlotState {
  status: "idle" | "connecting" | "connected" | "error";
  connection?: BleConnection;
  deviceName?: string;
  packetCount: number;
  lastPacketTs?: number;
  lastBytes?: Uint8Array;
  lastService?: string;
  lastCharacteristic?: string;
  error?: string;
}

interface RecordingPacket {
  slotId: string;
  ts: number;
  service: string;
  characteristic: string;
  bytes: Uint8Array;
}

function buildSlots(cfg: BoatConfig): DeviceSlot[] {
  const slots: DeviceSlot[] = [];
  if (cfg.hasBoatAccelerometer !== false) {
    slots.push({
      id: "boat",
      kind: "boat",
      label: "Boat accelerometer",
      hint: "IMU mounted on the hull or rigger — measures surge / heave / roll.",
    });
  }
  if (cfg.speedSource !== "none") {
    slots.push({
      id: "stroke-coach",
      kind: "stroke-coach",
      label: "Stroke coach",
      hint: cfg.speedSource === "gps" ? "GPS-based stroke coach (e.g. NK SpeedCoach GPS)." : "Impeller-based stroke coach.",
    });
  }
  const oars = cfg.oarSensorMode === "multiple" && cfg.oarSensors?.length
    ? cfg.oarSensors.map((o, i) => ({
        id: `oar-${i}`,
        kind: "oar" as const,
        label: `Oar sensor — seat ${o.seat} ${o.side}`,
        hint: "Accelerometer on the oar shaft or sleeve.",
      }))
    : cfg.side === "sculling"
      ? [{ id: "oar-0", kind: "oar" as const, label: `Oar sensor — ${cfg.scullingOar ?? "port"} scull`, hint: "Oar-mounted accelerometer." }]
      : [{ id: "oar-0", kind: "oar" as const, label: `Oar sensor — ${cfg.side} blade`, hint: "Oar-mounted accelerometer." }];
  slots.push(...oars);
  return slots;
}

function fmtElapsed(ms: number): string {
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const sec = s % 60;
  return `${m}:${sec.toString().padStart(2, "0")}`;
}

interface LiveRowPanelProps {
  boatConfig: BoatConfig;
  onSaveRecording?: (rec: { startedAt: string; durationMs: number; packets: RecordingPacket[]; devices: { slotId: string; deviceName: string }[] }) => void;
}

export default function LiveRowPanel({ boatConfig, onSaveRecording }: LiveRowPanelProps) {
  const supported = isWebBluetoothAvailable();
  const slots = useMemo(() => buildSlots(boatConfig), [boatConfig]);
  const [slotStates, setSlotStates] = useState<Record<string, SlotState>>({});
  const [recording, setRecording] = useState<{ startedAt: number; startedIso: string } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [packetTotal, setPacketTotal] = useState(0);
  const recordedRef = useRef<RecordingPacket[]>([]);
  // Live registry of active connections — avoids stale-closure issues in unmount cleanup.
  const connectionsRef = useRef<Map<string, BleConnection>>(new Map());
  // Recording-active flag readable inside the per-packet handler without re-binding it.
  const recordingActiveRef = useRef(false);

  // Tick recording timer
  useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => setElapsed(performance.now() - recording.startedAt), 250);
    return () => window.clearInterval(id);
  }, [recording]);

  // Clean up all connections on unmount (reads from the live ref, not stale state)
  useEffect(() => {
    return () => {
      for (const conn of connectionsRef.current.values()) {
        conn.disconnect().catch(() => { /* */ });
      }
      connectionsRef.current.clear();
    };
  }, []);

  // When boat config changes, drop connections for slots that no longer exist.
  useEffect(() => {
    const validIds = new Set(slots.map(s => s.id));
    for (const [slotId, conn] of connectionsRef.current.entries()) {
      if (!validIds.has(slotId)) {
        conn.disconnect().catch(() => { /* */ });
        connectionsRef.current.delete(slotId);
        setSlotStates(prev => {
          if (!prev[slotId]) return prev;
          const { [slotId]: _, ...rest } = prev;
          return rest;
        });
      }
    }
  }, [slots]);

  const handlePacket = useCallback((slotId: string, p: BlePacket) => {
    setSlotStates(prev => {
      const cur = prev[slotId];
      if (!cur) return prev;
      return {
        ...prev,
        [slotId]: {
          ...cur,
          packetCount: cur.packetCount + 1,
          lastPacketTs: p.ts,
          lastBytes: p.bytes,
          lastService: p.serviceUuid,
          lastCharacteristic: p.characteristicUuid,
        },
      };
    });
    // Only buffer when actively recording (and respect the 500k cap).
    if (recordingActiveRef.current && recordedRef.current.length < 500_000) {
      recordedRef.current.push({
        slotId,
        ts: p.ts,
        service: p.serviceUuid,
        characteristic: p.characteristicUuid,
        bytes: p.bytes,
      });
      setPacketTotal(n => n + 1);
    }
  }, []);

  const connectSlot = async (slot: DeviceSlot) => {
    setSlotStates(prev => ({ ...prev, [slot.id]: { ...(prev[slot.id] ?? { packetCount: 0 }), status: "connecting", error: undefined } }));
    try {
      const device = await pickBluetoothDevice();
      const conn = await connectAndSubscribe(
        device,
        p => handlePacket(slot.id, p),
        () => setSlotStates(prev => prev[slot.id]
          ? { ...prev, [slot.id]: { ...prev[slot.id], status: "idle", connection: undefined, deviceName: undefined } }
          : prev),
      );
      connectionsRef.current.set(slot.id, conn);
      setSlotStates(prev => ({
        ...prev,
        [slot.id]: {
          status: "connected",
          connection: conn,
          deviceName: device.name ?? "(unnamed device)",
          packetCount: 0,
        },
      }));
    } catch (e) {
      const msg = (e as Error).message;
      // User-cancelled chooser comes back as NotFoundError — silent reset.
      const cancelled = msg.includes("User cancelled") || msg.includes("chooser cancelled");
      setSlotStates(prev => ({
        ...prev,
        [slot.id]: {
          ...(prev[slot.id] ?? { packetCount: 0 }),
          status: cancelled ? "idle" : "error",
          error: cancelled ? undefined : msg,
        },
      }));
    }
  };

  const disconnectSlot = async (slot: DeviceSlot) => {
    const conn = connectionsRef.current.get(slot.id);
    if (conn) {
      await conn.disconnect().catch(() => { /* */ });
      connectionsRef.current.delete(slot.id);
    }
    setSlotStates(prev => ({
      ...prev,
      [slot.id]: { status: "idle", packetCount: 0 },
    }));
  };

  const connectedCount = Object.values(slotStates).filter(s => s.status === "connected").length;

  const startRecording = () => {
    recordedRef.current = [];
    setPacketTotal(0);
    setElapsed(0);
    recordingActiveRef.current = true;
    setRecording({ startedAt: performance.now(), startedIso: new Date().toISOString() });
  };

  const downloadRecording = (
    startedIso: string,
    durationMs: number,
    devices: { slotId: string; deviceName: string }[],
    packets: RecordingPacket[],
  ) => {
    const payload = {
      schema: "rowing-analyzer.live-row.v1",
      startedAt: startedIso,
      durationMs,
      devices,
      packets: packets.map(p => ({
        slotId: p.slotId,
        tMs: Math.round(p.ts),
        service: p.service,
        characteristic: p.characteristic,
        hex: bytesToHex(p.bytes),
      })),
    };
    try {
      const blob = new Blob([JSON.stringify(payload)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `live-row-${startedIso.replace(/[:.]/g, "-")}.json`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      /* download failure is non-fatal */
    }
  };

  const stopRecording = () => {
    if (!recording) return;
    recordingActiveRef.current = false;
    const durationMs = performance.now() - recording.startedAt;
    const devices = Object.entries(slotStates)
      .filter(([, s]) => s.deviceName)
      .map(([slotId, s]) => ({ slotId, deviceName: s.deviceName ?? "" }));
    const packets = recordedRef.current.slice();
    downloadRecording(recording.startedIso, durationMs, devices, packets);
    onSaveRecording?.({
      startedAt: recording.startedIso,
      durationMs,
      packets,
      devices,
    });
    recordedRef.current = [];
    setPacketTotal(0);
    setRecording(null);
  };

  const discardRecording = () => {
    recordingActiveRef.current = false;
    recordedRef.current = [];
    setPacketTotal(0);
    setElapsed(0);
    setRecording(null);
  };

  if (!supported) {
    return (
      <div className="bg-card border rounded-xl p-6 space-y-3">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-5 w-5 text-amber-500" />
          <h2 className="text-lg font-semibold">Web Bluetooth not available</h2>
        </div>
        <p className="text-sm text-muted-foreground">
          Live Row needs the Web Bluetooth API, which works in <strong>Chrome, Edge, and Opera</strong> on
          desktop and Android. It is <strong>not supported in Safari or on iOS</strong>.
        </p>
        <p className="text-sm text-muted-foreground">
          Switch to a supported browser to pair your sensors, or upload an Excel file from the Upload tab
          to analyse a recorded session.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Header & recording controls */}
      <div className="bg-card border rounded-xl p-5 space-y-3">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-lg font-semibold flex items-center gap-2">
              <Bluetooth className="h-5 w-5 text-primary" /> Live Row
            </h2>
            <p className="text-sm text-muted-foreground">
              Pair your accelerometers and stroke coach over Bluetooth, then record a row in real-time.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {recording ? (
              <>
                <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-red-500/10 border border-red-500/30 text-red-500">
                  <Circle className="h-2.5 w-2.5 fill-current animate-pulse" />
                  <span className="text-sm font-semibold tabular-nums">{fmtElapsed(elapsed)}</span>
                  <span className="text-xs text-muted-foreground">· {packetTotal.toLocaleString()} packets</span>
                </div>
                <button
                  onClick={stopRecording}
                  className="px-3 py-1.5 rounded-lg text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 flex items-center gap-1.5">
                  <Square className="h-4 w-4" /> Stop & save
                </button>
                <button
                  onClick={discardRecording}
                  title="Discard recording without saving"
                  className="px-2 py-1.5 rounded-lg border text-sm text-muted-foreground hover:text-destructive hover:border-destructive/60">
                  <Trash2 className="h-4 w-4" />
                </button>
              </>
            ) : (
              <button
                onClick={startRecording}
                disabled={connectedCount === 0}
                title={connectedCount === 0 ? "Connect at least one device first" : "Start recording"}
                className="px-3 py-1.5 rounded-lg text-sm font-semibold bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5">
                <Play className="h-4 w-4" /> Start recording
              </button>
            )}
          </div>
        </div>

        {/* Disclaimer about protocol decoding */}
        <div className="bg-amber-500/5 border border-amber-500/30 rounded-lg p-2.5 text-xs text-muted-foreground">
          <strong className="text-foreground">Early access:</strong> the picker accepts any Bluetooth device, and we
          auto-subscribe to every notify channel so raw data flows immediately. Protocol-specific decoding
          (NK SpeedCoach stroke rate, vendor-specific IMU axes) will be added per-device — for now you'll see
          the byte stream and a best-effort numeric parse. Saved recordings include raw packets and timestamps.
        </div>
      </div>

      {/* Device slots based on boat config */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        {slots.map(slot => {
          const st = slotStates[slot.id] ?? { status: "idle" as const, packetCount: 0 };
          const isConnected = st.status === "connected";
          const isConnecting = st.status === "connecting";
          const parsed = st.lastBytes ? tryParseNumeric(st.lastBytes) : null;
          return (
            <div key={slot.id} className="bg-card border rounded-xl p-4 space-y-2.5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-semibold flex items-center gap-1.5">
                    <Activity className="h-4 w-4 text-muted-foreground" />
                    {slot.label}
                  </p>
                  <p className="text-xs text-muted-foreground mt-0.5">{slot.hint}</p>
                </div>
                <StatusBadge status={st.status} />
              </div>

              {isConnected && st.deviceName && (
                <div className="text-xs text-muted-foreground">
                  Paired with <span className="font-medium text-foreground">{st.deviceName}</span>
                </div>
              )}

              {isConnected && (
                <div className="bg-muted/40 rounded-md p-2 space-y-1 text-xs font-mono">
                  <div className="flex justify-between text-muted-foreground">
                    <span>Packets</span>
                    <span className="tabular-nums">{st.packetCount.toLocaleString()}</span>
                  </div>
                  {st.lastBytes && st.lastBytes.length > 0 ? (
                    <>
                      <div className="text-foreground/80 break-all">{bytesToHex(st.lastBytes)}</div>
                      {parsed && (
                        <div className="text-primary/80 tabular-nums">
                          ≈ [{parsed.map(v => Math.abs(v) >= 100 ? v.toFixed(0) : v.toFixed(2)).join(", ")}]
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="text-muted-foreground italic">Waiting for first packet…</div>
                  )}
                </div>
              )}

              {st.error && (
                <div className="text-xs text-destructive flex items-start gap-1.5">
                  <X className="h-3 w-3 mt-0.5 shrink-0" /> <span>{st.error}</span>
                </div>
              )}

              <div className="flex gap-1.5">
                {isConnected ? (
                  <button
                    onClick={() => disconnectSlot(slot)}
                    className="text-xs px-2.5 py-1.5 rounded border bg-background hover:border-destructive/60 hover:text-destructive flex-1">
                    Disconnect
                  </button>
                ) : (
                  <button
                    onClick={() => connectSlot(slot)}
                    disabled={isConnecting}
                    className="text-xs px-2.5 py-1.5 rounded border bg-primary text-primary-foreground border-primary hover:opacity-90 disabled:opacity-60 flex-1 flex items-center justify-center gap-1.5">
                    <Bluetooth className="h-3.5 w-3.5" />
                    {isConnecting ? "Pairing…" : "Pair Bluetooth device"}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>

      <p className="text-xs text-muted-foreground">
        Devices are listed based on your active boat setup. Change the boat class, oar sensor count,
        or stroke-coach speed source in <strong>Boat Setup</strong> (Upload tab) to add or remove slots here.
      </p>
    </div>
  );
}

function StatusBadge({ status }: { status: SlotState["status"] }) {
  const cfg = {
    idle:        { label: "Not paired", cls: "bg-muted text-muted-foreground" },
    connecting:  { label: "Pairing…",   cls: "bg-amber-500/15 text-amber-600" },
    connected:   { label: "Live",       cls: "bg-emerald-500/15 text-emerald-600" },
    error:       { label: "Error",      cls: "bg-destructive/15 text-destructive" },
  }[status];
  return (
    <span className={`text-[10px] px-2 py-0.5 rounded-full font-semibold uppercase tracking-wide ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}
