import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { analyzeData, formatDuration } from "@/lib/analysis";
import {
  BLE_WEB,
  BLEDevice,
  bleAvailable,
  bleManager,
  defaultRole,
  detectDeviceType,
  DeviceRole,
  subscribeHRM,
  subscribeWitMotion,
  type UnsubscribeFn,
} from "@/lib/ble";
import { LiveAnalyzer } from "@/lib/liveAnalysis";
import { saveSession, StoredSession } from "@/lib/storage";

type Phase = "idle" | "scanning" | "paired" | "rowing" | "summary";

const ROLE_LABELS: Record<DeviceRole, string> = {
  boat: "Boat Sensor",
  oar: "Oar Sensor",
  hrm: "Heart Rate",
  speedcoach: "Stroke Coach",
  unassigned: "Unassigned",
};

const ROLE_ORDER: DeviceRole[] = ["boat", "oar", "hrm", "speedcoach"];

function SignalBars({ rssi, color }: { rssi: number; color: string }) {
  const level = rssi >= -60 ? 4 : rssi >= -70 ? 3 : rssi >= -80 ? 2 : 1;
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", gap: 2 }}>
      {[1, 2, 3, 4].map((b) => (
        <View
          key={b}
          style={{
            width: 3,
            height: 4 + b * 3,
            backgroundColor: b <= level ? color : color + "30",
            borderRadius: 1,
          }}
        />
      ))}
    </View>
  );
}

function Waveform({
  data,
  color,
  height = 48,
}: {
  data: { v: number }[];
  color: string;
  height?: number;
}) {
  if (!data.length) return <View style={{ height }} />;
  const max = Math.max(...data.map((d) => d.v), 0.001);
  const pts = data.slice(-120); // show last 120 points
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "flex-end",
        height,
        gap: 1,
        overflow: "hidden",
      }}
    >
      {pts.map((d, i) => (
        <View
          key={i}
          style={{
            flex: 1,
            height: Math.max(2, (d.v / max) * height),
            backgroundColor: color,
            opacity: 0.8,
            borderRadius: 1,
          }}
        />
      ))}
    </View>
  );
}

export default function StartRowScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const [phase, setPhase] = useState<Phase>("idle");
  const [devices, setDevices] = useState<BLEDevice[]>([]);
  const [liveData, setLiveData] = useState({
    strokeRate: 0,
    totalStrokes: 0,
    hr: 0,
    waveform: [] as { v: number }[],
  });
  const [elapsedSec, setElapsedSec] = useState(0);
  const [summary, setSummary] = useState<StoredSession | null>(null);
  const [saved, setSaved] = useState(false);

  const analyzerRef = useRef(new LiveAnalyzer());
  const subsRef = useRef<UnsubscribeFn[]>([]);
  const scanSubRef = useRef<any>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const metricIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const pulseAnim = useRef(new Animated.Value(1)).current;

  const isWeb = Platform.OS === "web";
  const topPad = isWeb ? 67 : insets.top;
  const bottomPad = isWeb ? 34 : insets.bottom;

  // Pulse animation for scanning state
  useEffect(() => {
    if (phase === "scanning") {
      const loop = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, {
            toValue: 1.15,
            duration: 800,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(pulseAnim, {
            toValue: 1,
            duration: 800,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
        ])
      );
      loop.start();
      return () => loop.stop();
    }
    pulseAnim.setValue(1);
  }, [phase, pulseAnim]);

  const stopScan = useCallback(() => {
    if (scanSubRef.current) {
      scanSubRef.current.remove?.();
      scanSubRef.current = null;
    }
    bleManager?.stopDeviceScan?.();
  }, []);

  const startScan = useCallback(async () => {
    if (!bleAvailable) return;
    setDevices([]);
    setPhase("scanning");

    bleManager.startDeviceScan(
      null,
      { allowDuplicates: false },
      (error: any, device: any) => {
        if (error || !device?.name) return;
        const type = detectDeviceType(device.name);
        setDevices((prev) => {
          if (prev.find((d) => d.id === device.id)) return prev;
          return [
            ...prev,
            {
              id: device.id,
              name: device.name ?? "Unknown",
              rssi: device.rssi ?? -100,
              type,
              role: defaultRole(type),
              connected: false,
            },
          ];
        });
      }
    );

    // Auto-stop scan after 15 seconds
    setTimeout(() => {
      stopScan();
      if (phase === "scanning") setPhase("idle");
    }, 15_000);
  }, [bleAvailable, phase, stopScan]);

  const connectDevice = useCallback(
    async (device: BLEDevice) => {
      if (!bleAvailable) return;
      stopScan();

      try {
        const analyzer = analyzerRef.current;
        let unsub: UnsubscribeFn;

        if (device.type === "witmotion") {
          unsub = await subscribeWitMotion(device.id, (data) => {
            analyzer.push(data.mag, Date.now());
          });
        } else if (device.type === "hrm") {
          unsub = await subscribeHRM(device.id, (hr) => {
            setLiveData((prev) => ({ ...prev, hr }));
          });
        } else {
          // Generic connect for SpeedCoach / unknown
          const d = await bleManager.connectToDevice(device.id);
          await d.discoverAllServicesAndCharacteristics();
          unsub = () => {
            bleManager.cancelDeviceConnection(device.id);
          };
        }

        subsRef.current.push(unsub);
        setDevices((prev) =>
          prev.map((d) => (d.id === device.id ? { ...d, connected: true } : d))
        );
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      } catch (err) {
        Alert.alert("Connection failed", `Could not connect to ${device.name}.`);
      }
    },
    [bleAvailable, stopScan]
  );

  const setDeviceRole = useCallback((id: string, role: DeviceRole) => {
    setDevices((prev) => prev.map((d) => (d.id === id ? { ...d, role } : d)));
  }, []);

  const connectedDevices = devices.filter((d) => d.connected);
  const hasBoatSensor = connectedDevices.some(
    (d) => d.role === "boat" || d.role === "speedcoach"
  );
  const canStartRow = hasBoatSensor;

  const startRowing = useCallback(() => {
    if (!canStartRow) return;
    analyzerRef.current.reset();
    setElapsedSec(0);
    setPhase("rowing");
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);

    // Timer
    timerRef.current = setInterval(() => {
      setElapsedSec((s) => s + 1);
    }, 1000);

    // Metrics update
    metricIntervalRef.current = setInterval(() => {
      const a = analyzerRef.current;
      setLiveData((prev) => ({
        ...prev,
        strokeRate: a.getStrokeRate(),
        totalStrokes: a.getTotalStrokes(),
        waveform: a.getWaveform(),
      }));
    }, 500);
  }, [canStartRow]);

  const stopRowing = useCallback(async () => {
    if (timerRef.current) clearInterval(timerRef.current);
    if (metricIntervalRef.current) clearInterval(metricIntervalRef.current);

    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);

    const analyzer = analyzerRef.current;
    const rawData = analyzer.exportDataPoints();
    const result = analyzeData(rawData);
    const id =
      Date.now().toString() + Math.random().toString(36).substr(2, 9);

    const session: StoredSession = {
      id,
      fileName: `Live Row ${new Date().toLocaleDateString()}`,
      description: connectedDevices.map((d) => d.name).join(", "),
      boatClass: "1x",
      uploadedAt: new Date().toISOString(),
      deviceLabels: ["Boat (live)", "Oar (live)"],
      summary: result.summary,
      waveform: result.waveform,
    };

    setSummary(session);
    setSaved(false);
    setPhase("summary");
  }, [connectedDevices]);

  const handleSave = async () => {
    if (!summary) return;
    await saveSession(summary);
    setSaved(true);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const handleReset = () => {
    // Disconnect all
    subsRef.current.forEach((unsub) => unsub());
    subsRef.current = [];
    setDevices([]);
    setSummary(null);
    setSaved(false);
    setElapsedSec(0);
    setPhase("idle");
    analyzerRef.current.reset();
  };

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      stopScan();
      if (timerRef.current) clearInterval(timerRef.current);
      if (metricIntervalRef.current) clearInterval(metricIntervalRef.current);
      subsRef.current.forEach((unsub) => unsub());
    };
  }, [stopScan]);

  const notAvailable = BLE_WEB || !bleAvailable;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      {/* Header */}
      <View
        style={[
          styles.header,
          { paddingTop: topPad + 12, borderBottomColor: colors.border },
        ]}
      >
        <Text style={[styles.headerTitle, { color: colors.foreground }]}>
          Start Row
        </Text>
        {phase === "rowing" && (
          <View
            style={[styles.liveBadge, { backgroundColor: colors.destructive }]}
          >
            <View style={styles.liveDot} />
            <Text style={styles.liveText}>LIVE</Text>
          </View>
        )}
      </View>

      <ScrollView
        style={{ flex: 1 }}
        contentContainerStyle={{ paddingBottom: bottomPad + 100 }}
      >
        {/* BLE unavailable notice (Expo Go / web) */}
        {notAvailable && (
          <View
            style={[
              styles.noticeBanner,
              {
                backgroundColor: colors.accent,
                borderColor: colors.primary + "50",
              },
            ]}
          >
            <Feather name="bluetooth" size={16} color={colors.primary} />
            <Text style={[styles.noticeText, { color: colors.accentForeground }]}>
              Bluetooth requires the published app. Upload NK SpeedCoach Excel
              exports from the Upload tab until then.
            </Text>
          </View>
        )}

        {/* ── IDLE / SCANNING phase ────────────────────────────────────── */}
        {(phase === "idle" || phase === "scanning") && (
          <View style={styles.body}>
            {/* Scan button */}
            <View style={styles.scanSection}>
              <Animated.View
                style={{
                  transform: [{ scale: pulseAnim }],
                  alignItems: "center",
                }}
              >
                <TouchableOpacity
                  onPress={phase === "scanning" ? stopScan : startScan}
                  disabled={notAvailable}
                  activeOpacity={0.8}
                  style={[
                    styles.scanButton,
                    {
                      backgroundColor:
                        phase === "scanning"
                          ? colors.primary
                          : notAvailable
                          ? colors.muted
                          : colors.primary,
                      borderRadius: 56,
                      opacity: notAvailable ? 0.5 : 1,
                    },
                  ]}
                >
                  {phase === "scanning" ? (
                    <ActivityIndicator color="#fff" size="large" />
                  ) : (
                    <Feather name="bluetooth" size={36} color="#fff" />
                  )}
                </TouchableOpacity>
              </Animated.View>
              <Text
                style={[styles.scanLabel, { color: colors.foreground }]}
              >
                {phase === "scanning" ? "Scanning…" : "Scan for Devices"}
              </Text>
              <Text style={[styles.scanSub, { color: colors.mutedForeground }]}>
                {phase === "scanning"
                  ? "Looking for WitMotion, Stroke Coach, and Garmin HRM"
                  : "Turn on Bluetooth and make sure your devices are active"}
              </Text>
            </View>

            {/* Discovered devices */}
            {devices.length > 0 && (
              <View
                style={[
                  styles.deviceSection,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    borderRadius: colors.radius + 4,
                  },
                ]}
              >
                <Text
                  style={[styles.sectionLabel, { color: colors.mutedForeground }]}
                >
                  DISCOVERED DEVICES
                </Text>
                {devices.map((device, i) => (
                  <DeviceRow
                    key={device.id}
                    device={device}
                    colors={colors}
                    onConnect={() => connectDevice(device)}
                    onRoleChange={(role) => setDeviceRole(device.id, role)}
                    showDivider={i < devices.length - 1}
                  />
                ))}

                {connectedDevices.length > 0 && (
                  <TouchableOpacity
                    onPress={() => setPhase("paired")}
                    activeOpacity={0.8}
                    style={[
                      styles.continueBtn,
                      {
                        backgroundColor: colors.primary,
                        borderRadius: colors.radius + 2,
                      },
                    ]}
                  >
                    <Text style={styles.continueBtnText}>
                      Continue with {connectedDevices.length} device
                      {connectedDevices.length === 1 ? "" : "s"}
                    </Text>
                    <Feather name="arrow-right" size={16} color="#fff" />
                  </TouchableOpacity>
                )}
              </View>
            )}
          </View>
        )}

        {/* ── PAIRED phase ─────────────────────────────────────────────── */}
        {phase === "paired" && (
          <View style={styles.body}>
            <View
              style={[
                styles.deviceSection,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  borderRadius: colors.radius + 4,
                },
              ]}
            >
              <Text
                style={[styles.sectionLabel, { color: colors.mutedForeground }]}
              >
                CONNECTED DEVICES
              </Text>
              {connectedDevices.map((device, i) => (
                <DeviceRow
                  key={device.id}
                  device={device}
                  colors={colors}
                  onConnect={() => {}}
                  onRoleChange={(role) => setDeviceRole(device.id, role)}
                  showDivider={i < connectedDevices.length - 1}
                />
              ))}
            </View>

            {!hasBoatSensor && (
              <View
                style={[
                  styles.warnBanner,
                  {
                    backgroundColor: "#f97316" + "18",
                    borderColor: "#f97316" + "40",
                    borderRadius: colors.radius,
                  },
                ]}
              >
                <Feather name="alert-triangle" size={14} color="#f97316" />
                <Text style={[styles.warnText, { color: "#b45309" }]}>
                  Assign at least one device as "Boat Sensor" or "Stroke Coach"
                  for stroke rate detection.
                </Text>
              </View>
            )}

            <TouchableOpacity
              onPress={startRowing}
              disabled={!canStartRow}
              activeOpacity={0.85}
              style={[
                styles.startRowBtn,
                {
                  backgroundColor: canStartRow
                    ? colors.primary
                    : colors.muted,
                  borderRadius: colors.radius + 4,
                  opacity: canStartRow ? 1 : 0.5,
                },
              ]}
            >
              <Feather name="play" size={24} color={canStartRow ? "#fff" : colors.mutedForeground} />
              <Text
                style={[
                  styles.startRowBtnText,
                  { color: canStartRow ? "#fff" : colors.mutedForeground },
                ]}
              >
                Start Row
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              onPress={() => setPhase("scanning")}
              activeOpacity={0.7}
              style={{ alignItems: "center", paddingVertical: 8 }}
            >
              <Text style={[styles.backLink, { color: colors.mutedForeground }]}>
                Add more devices
              </Text>
            </TouchableOpacity>
          </View>
        )}

        {/* ── ROWING phase ─────────────────────────────────────────────── */}
        {phase === "rowing" && (
          <View style={styles.body}>
            {/* Timer */}
            <Text
              style={[styles.timer, { color: colors.mutedForeground }]}
            >
              {formatDuration(elapsedSec)}
            </Text>

            {/* Main stroke rate display */}
            <View style={styles.rateBlock}>
              <Text style={[styles.rateBig, { color: colors.primary }]}>
                {liveData.strokeRate > 0
                  ? liveData.strokeRate.toFixed(1)
                  : "—"}
              </Text>
              <Text style={[styles.rateUnit, { color: colors.mutedForeground }]}>
                spm
              </Text>
            </View>

            {/* Secondary metrics row */}
            <View style={styles.secondaryRow}>
              <View
                style={[
                  styles.metricPill,
                  {
                    backgroundColor: colors.card,
                    borderColor: colors.border,
                    borderRadius: colors.radius + 8,
                  },
                ]}
              >
                <Feather name="activity" size={12} color={colors.mutedForeground} />
                <Text style={[styles.pillValue, { color: colors.foreground }]}>
                  {liveData.totalStrokes}
                </Text>
                <Text style={[styles.pillLabel, { color: colors.mutedForeground }]}>
                  strokes
                </Text>
              </View>
              {liveData.hr > 0 && (
                <View
                  style={[
                    styles.metricPill,
                    {
                      backgroundColor: colors.card,
                      borderColor: colors.border,
                      borderRadius: colors.radius + 8,
                    },
                  ]}
                >
                  <Feather name="heart" size={12} color="#e83535" />
                  <Text style={[styles.pillValue, { color: colors.foreground }]}>
                    {liveData.hr}
                  </Text>
                  <Text style={[styles.pillLabel, { color: colors.mutedForeground }]}>
                    bpm
                  </Text>
                </View>
              )}
            </View>

            {/* Live waveform */}
            <View
              style={[
                styles.waveformCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  borderRadius: colors.radius + 4,
                },
              ]}
            >
              <Text
                style={[styles.waveformLabel, { color: colors.mutedForeground }]}
              >
                Boat acceleration (live)
              </Text>
              {liveData.waveform.length > 0 ? (
                <Waveform
                  data={liveData.waveform}
                  color={colors.primary}
                  height={56}
                />
              ) : (
                <View style={styles.waveformEmpty}>
                  <ActivityIndicator color={colors.mutedForeground} size="small" />
                  <Text
                    style={[
                      styles.waveformEmptyText,
                      { color: colors.mutedForeground },
                    ]}
                  >
                    Waiting for sensor data…
                  </Text>
                </View>
              )}
            </View>

            {/* Connected device indicators */}
            <View style={styles.devicePills}>
              {connectedDevices.map((d) => (
                <View
                  key={d.id}
                  style={[
                    styles.devicePill,
                    {
                      backgroundColor: colors.success + "18",
                      borderRadius: colors.radius,
                    },
                  ]}
                >
                  <View
                    style={[styles.deviceDot, { backgroundColor: colors.success }]}
                  />
                  <Text
                    style={[styles.devicePillText, { color: colors.success }]}
                  >
                    {ROLE_LABELS[d.role] !== "Unassigned"
                      ? ROLE_LABELS[d.role]
                      : d.name}
                  </Text>
                </View>
              ))}
            </View>

            {/* Stop button */}
            <TouchableOpacity
              onPress={stopRowing}
              activeOpacity={0.85}
              style={[
                styles.stopBtn,
                {
                  backgroundColor: colors.destructive,
                  borderRadius: colors.radius + 4,
                },
              ]}
            >
              <Feather name="square" size={20} color="#fff" />
              <Text style={styles.stopBtnText}>Stop</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* ── SUMMARY phase ────────────────────────────────────────────── */}
        {phase === "summary" && summary && (
          <View style={styles.body}>
            <View
              style={[
                styles.summaryCard,
                {
                  backgroundColor: colors.card,
                  borderColor: colors.border,
                  borderRadius: colors.radius + 4,
                },
              ]}
            >
              <Text
                style={[styles.summaryTitle, { color: colors.foreground }]}
              >
                Session Complete
              </Text>
              <View style={styles.summaryGrid}>
                <SummaryTile
                  icon="clock"
                  label="Duration"
                  value={formatDuration(summary.summary.duration)}
                  colors={colors}
                />
                <SummaryTile
                  icon="activity"
                  label="Strokes"
                  value={summary.summary.strokeCount.toLocaleString()}
                  colors={colors}
                />
                <SummaryTile
                  icon="trending-up"
                  label="Avg Rate"
                  value={`${summary.summary.avgRate.toFixed(1)} spm`}
                  colors={colors}
                  highlight
                />
                <SummaryTile
                  icon="pause"
                  label="Rest"
                  value={`${Math.round(summary.summary.restFraction * 100)}%`}
                  colors={colors}
                />
              </View>

              {saved ? (
                <View
                  style={[
                    styles.savedBadge,
                    {
                      backgroundColor: colors.success + "18",
                      borderColor: colors.success + "40",
                      borderRadius: colors.radius,
                    },
                  ]}
                >
                  <Feather name="check-circle" size={16} color={colors.success} />
                  <Text style={[styles.savedText, { color: colors.success }]}>
                    Saved to Sessions
                  </Text>
                </View>
              ) : (
                <TouchableOpacity
                  onPress={handleSave}
                  activeOpacity={0.8}
                  style={[
                    styles.saveBtn,
                    {
                      backgroundColor: colors.primary,
                      borderRadius: colors.radius + 2,
                    },
                  ]}
                >
                  <Feather name="save" size={16} color="#fff" />
                  <Text style={styles.saveBtnText}>Save Session</Text>
                </TouchableOpacity>
              )}
            </View>

            <TouchableOpacity
              onPress={handleReset}
              activeOpacity={0.7}
              style={{ alignItems: "center", paddingVertical: 12 }}
            >
              <Text style={[styles.backLink, { color: colors.primary }]}>
                Row again
              </Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>
    </View>
  );
}

// ── Sub-components ─────────────────────────────────────────────────────────

function DeviceRow({
  device,
  colors,
  onConnect,
  onRoleChange,
  showDivider,
}: {
  device: BLEDevice;
  colors: ReturnType<typeof useColors>;
  onConnect: () => void;
  onRoleChange: (role: DeviceRole) => void;
  showDivider: boolean;
}) {
  const [showRolePicker, setShowRolePicker] = useState(false);

  const typeIcon: Record<string, keyof typeof Feather.glyphMap> = {
    witmotion: "cpu",
    hrm: "heart",
    speedcoach: "wind",
    unknown: "radio",
  };

  return (
    <View>
      <View style={styles.deviceRow}>
        <View
          style={[
            styles.deviceIconWrap,
            {
              backgroundColor: device.connected
                ? colors.success + "18"
                : colors.muted,
              borderRadius: 8,
            },
          ]}
        >
          <Feather
            name={typeIcon[device.type] ?? "radio"}
            size={16}
            color={device.connected ? colors.success : colors.mutedForeground}
          />
        </View>
        <View style={{ flex: 1 }}>
          <Text
            style={[styles.deviceName, { color: colors.foreground }]}
            numberOfLines={1}
          >
            {device.name}
          </Text>
          <Pressable onPress={() => setShowRolePicker((v) => !v)}>
            <Text style={[styles.deviceRole, { color: colors.primary }]}>
              {ROLE_LABELS[device.role]}{" "}
              <Feather name="chevron-down" size={11} color={colors.primary} />
            </Text>
          </Pressable>
        </View>
        <View style={{ alignItems: "flex-end", gap: 6 }}>
          <SignalBars rssi={device.rssi} color={colors.mutedForeground} />
          {!device.connected ? (
            <TouchableOpacity
              onPress={onConnect}
              activeOpacity={0.8}
              style={[
                styles.connectBtn,
                {
                  backgroundColor: colors.primary,
                  borderRadius: colors.radius,
                },
              ]}
            >
              <Text style={styles.connectBtnText}>Connect</Text>
            </TouchableOpacity>
          ) : (
            <View
              style={[
                styles.connectedBadge,
                { backgroundColor: colors.success + "18", borderRadius: 4 },
              ]}
            >
              <Feather name="check" size={10} color={colors.success} />
              <Text style={[styles.connectedText, { color: colors.success }]}>
                Connected
              </Text>
            </View>
          )}
        </View>
      </View>

      {showRolePicker && (
        <View
          style={[
            styles.rolePicker,
            { backgroundColor: colors.muted, borderRadius: colors.radius },
          ]}
        >
          {ROLE_ORDER.map((role) => (
            <TouchableOpacity
              key={role}
              onPress={() => {
                onRoleChange(role);
                setShowRolePicker(false);
              }}
              style={[
                styles.roleOption,
                device.role === role && {
                  backgroundColor: colors.primary + "18",
                },
              ]}
            >
              <Text
                style={[
                  styles.roleOptionText,
                  {
                    color:
                      device.role === role ? colors.primary : colors.foreground,
                    fontFamily:
                      device.role === role
                        ? "Inter_600SemiBold"
                        : "Inter_400Regular",
                  },
                ]}
              >
                {ROLE_LABELS[role]}
              </Text>
              {device.role === role && (
                <Feather name="check" size={12} color={colors.primary} />
              )}
            </TouchableOpacity>
          ))}
        </View>
      )}

      {showDivider && (
        <View
          style={[styles.rowDivider, { backgroundColor: colors.border }]}
        />
      )}
    </View>
  );
}

function SummaryTile({
  icon,
  label,
  value,
  colors,
  highlight = false,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  value: string;
  colors: ReturnType<typeof useColors>;
  highlight?: boolean;
}) {
  return (
    <View
      style={[
        styles.summaryTile,
        {
          backgroundColor: highlight ? colors.accent : colors.muted,
          borderRadius: colors.radius + 2,
        },
      ]}
    >
      <Feather
        name={icon}
        size={14}
        color={highlight ? colors.primary : colors.mutedForeground}
      />
      <Text style={[styles.summaryTileLabel, { color: colors.mutedForeground }]}>
        {label}
      </Text>
      <Text
        style={[
          styles.summaryTileValue,
          { color: highlight ? colors.primary : colors.foreground },
        ]}
      >
        {value}
      </Text>
    </View>
  );
}

// ── Styles ─────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    paddingHorizontal: 20,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    alignItems: "flex-end",
    justifyContent: "space-between",
  },
  headerTitle: { fontSize: 28, fontFamily: "Inter_700Bold" },
  liveBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    marginBottom: 2,
  },
  liveDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: "#fff" },
  liveText: {
    color: "#fff",
    fontSize: 11,
    fontFamily: "Inter_700Bold",
    letterSpacing: 1,
  },
  noticeBanner: {
    flexDirection: "row",
    gap: 10,
    padding: 14,
    marginHorizontal: 16,
    marginTop: 12,
    borderWidth: 1,
    borderRadius: 8,
  },
  noticeText: { flex: 1, fontSize: 13, fontFamily: "Inter_400Regular", lineHeight: 19 },
  body: { padding: 16, gap: 16 },
  scanSection: { alignItems: "center", paddingVertical: 16, gap: 10 },
  scanButton: {
    width: 112,
    height: 112,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  scanLabel: { fontSize: 18, fontFamily: "Inter_600SemiBold" },
  scanSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    lineHeight: 19,
    maxWidth: 280,
  },
  deviceSection: {
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 0,
  },
  sectionLabel: {
    fontSize: 10,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 1,
    textTransform: "uppercase",
    marginBottom: 10,
  },
  deviceRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 8,
  },
  deviceIconWrap: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  deviceName: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  deviceRole: { fontSize: 12, fontFamily: "Inter_500Medium", marginTop: 1 },
  connectBtn: { paddingHorizontal: 10, paddingVertical: 5 },
  connectBtnText: { fontSize: 12, fontFamily: "Inter_600SemiBold", color: "#fff" },
  connectedBadge: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 3,
  },
  connectedText: { fontSize: 11, fontFamily: "Inter_500Medium" },
  rowDivider: { height: StyleSheet.hairlineWidth, marginVertical: 2 },
  rolePicker: {
    marginTop: 4,
    marginBottom: 8,
    overflow: "hidden",
  },
  roleOption: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  roleOptionText: { fontSize: 14 },
  continueBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
    marginTop: 12,
  },
  continueBtnText: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#fff" },
  warnBanner: {
    flexDirection: "row",
    gap: 10,
    padding: 12,
    borderWidth: 1,
  },
  warnText: { flex: 1, fontSize: 13, fontFamily: "Inter_400Regular", lineHeight: 19 },
  startRowBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
    paddingVertical: 18,
  },
  startRowBtnText: { fontSize: 20, fontFamily: "Inter_700Bold" },
  backLink: { fontSize: 14, fontFamily: "Inter_500Medium" },
  timer: { textAlign: "center", fontSize: 22, fontFamily: "Inter_400Regular" },
  rateBlock: { alignItems: "center", gap: 0 },
  rateBig: {
    fontSize: 88,
    fontFamily: "Inter_700Bold",
    lineHeight: 96,
    textAlign: "center",
  },
  rateUnit: { fontSize: 20, fontFamily: "Inter_400Regular", marginTop: -8 },
  secondaryRow: {
    flexDirection: "row",
    justifyContent: "center",
    gap: 12,
  },
  metricPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderWidth: StyleSheet.hairlineWidth,
  },
  pillValue: { fontSize: 18, fontFamily: "Inter_700Bold" },
  pillLabel: { fontSize: 12, fontFamily: "Inter_400Regular" },
  waveformCard: {
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  waveformLabel: { fontSize: 11, fontFamily: "Inter_500Medium" },
  waveformEmpty: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 12 },
  waveformEmptyText: { fontSize: 13, fontFamily: "Inter_400Regular" },
  devicePills: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  devicePill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  deviceDot: { width: 6, height: 6, borderRadius: 3 },
  devicePillText: { fontSize: 12, fontFamily: "Inter_500Medium" },
  stopBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 10,
    paddingVertical: 16,
    marginTop: 8,
  },
  stopBtnText: { fontSize: 18, fontFamily: "Inter_700Bold", color: "#fff" },
  summaryCard: {
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 14,
  },
  summaryTitle: { fontSize: 18, fontFamily: "Inter_700Bold" },
  summaryGrid: { flexDirection: "row", gap: 8 },
  summaryTile: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 10,
    gap: 4,
  },
  summaryTileLabel: {
    fontSize: 9,
    fontFamily: "Inter_400Regular",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  summaryTileValue: { fontSize: 14, fontFamily: "Inter_700Bold", textAlign: "center" },
  savedBadge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 10,
    borderWidth: 1,
  },
  savedText: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
  saveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
  },
  saveBtnText: { fontSize: 15, fontFamily: "Inter_600SemiBold", color: "#fff" },
});
