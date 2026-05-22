import { Feather } from "@expo/vector-icons";
import { useFocusEffect } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { formatDuration } from "@/lib/analysis";
import { loadSessions, StoredSession } from "@/lib/storage";

function BarChart({
  sessions,
  getValue,
  getLabel,
  title,
  unit,
  color,
}: {
  sessions: StoredSession[];
  getValue: (s: StoredSession) => number;
  getLabel: (v: number) => string;
  title: string;
  unit: string;
  color: string;
}) {
  const colors = useColors();
  const values = sessions.map(getValue);
  const max = Math.max(...values, 0.001);
  const displayed = sessions.slice(0, 10).reverse();

  return (
    <View
      style={[
        styles.chartCard,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderRadius: colors.radius + 4,
        },
      ]}
    >
      <Text style={[styles.chartTitle, { color: colors.foreground }]}>{title}</Text>
      <View style={{ gap: 8, marginTop: 8 }}>
        {displayed.map((s, i) => {
          const val = getValue(s);
          const frac = max > 0 ? val / max : 0;
          const shortName = s.fileName.replace(/\.[^/.]+$/, "").slice(0, 22);
          return (
            <View key={s.id} style={styles.barRow}>
              <Text
                style={[styles.barLabel, { color: colors.mutedForeground }]}
                numberOfLines={1}
              >
                {shortName}
              </Text>
              <View
                style={[styles.barTrack, { backgroundColor: colors.muted }]}
              >
                <View
                  style={[
                    styles.barFill,
                    {
                      width: `${frac * 100}%`,
                      backgroundColor: color,
                      borderRadius: 3,
                    },
                  ]}
                />
              </View>
              <Text style={[styles.barValue, { color: colors.foreground }]}>
                {getLabel(val)}
              </Text>
            </View>
          );
        })}
      </View>
      <Text style={[styles.chartUnit, { color: colors.mutedForeground }]}>
        {unit}
      </Text>
    </View>
  );
}

function StatCard({
  label,
  value,
  sub,
  icon,
}: {
  label: string;
  value: string;
  sub?: string;
  icon: keyof typeof Feather.glyphMap;
}) {
  const colors = useColors();
  return (
    <View
      style={[
        styles.statCard,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderRadius: colors.radius + 2,
        },
      ]}
    >
      <Feather name={icon} size={16} color={colors.primary} />
      <Text style={[styles.statValue, { color: colors.foreground }]}>{value}</Text>
      <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>{label}</Text>
      {sub && (
        <Text style={[styles.statSub, { color: colors.mutedForeground }]}>{sub}</Text>
      )}
    </View>
  );
}

export default function TrendsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [sessions, setSessions] = useState<StoredSession[]>([]);

  useFocusEffect(
    useCallback(() => {
      loadSessions().then(setSessions);
    }, [])
  );

  const isWeb = Platform.OS === "web";
  const topPad = isWeb ? 67 : insets.top;
  const bottomPad = isWeb ? 34 : insets.bottom;

  const totalStrokes = sessions.reduce((a, s) => a + s.summary.strokeCount, 0);
  const totalDuration = sessions.reduce((a, s) => a + s.summary.duration, 0);
  const avgRate =
    sessions.length > 0
      ? sessions.reduce((a, s) => a + s.summary.avgRate, 0) / sessions.length
      : 0;
  const bestRate = sessions.length
    ? Math.max(...sessions.map((s) => s.summary.avgRate))
    : 0;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={{ paddingBottom: bottomPad + 100 }}
    >
      <View
        style={[
          styles.header,
          { paddingTop: topPad + 12, borderBottomColor: colors.border },
        ]}
      >
        <Text style={[styles.headerTitle, { color: colors.foreground }]}>
          Trends
        </Text>
        <Text style={[styles.headerSub, { color: colors.mutedForeground }]}>
          {sessions.length} session{sessions.length === 1 ? "" : "s"}
        </Text>
      </View>

      {sessions.length < 2 ? (
        <View style={styles.empty}>
          <View
            style={[
              styles.emptyIcon,
              { backgroundColor: colors.muted, borderRadius: 40 },
            ]}
          >
            <Feather name="trending-up" size={32} color={colors.mutedForeground} />
          </View>
          <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
            Not enough data
          </Text>
          <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
            Upload at least 2 sessions to see trends and comparisons.
          </Text>
        </View>
      ) : (
        <View style={styles.body}>
          {/* Summary stats */}
          <View style={styles.statRow}>
            <StatCard
              label="Total strokes"
              value={totalStrokes.toLocaleString()}
              icon="activity"
            />
            <StatCard
              label="Total time"
              value={formatDuration(totalDuration)}
              icon="clock"
            />
            <StatCard
              label="Avg rate"
              value={`${avgRate.toFixed(1)}`}
              sub="spm"
              icon="trending-up"
            />
            <StatCard
              label="Best rate"
              value={`${bestRate.toFixed(1)}`}
              sub="spm"
              icon="award"
            />
          </View>

          {/* Rate chart */}
          <BarChart
            sessions={sessions}
            getValue={(s) => s.summary.avgRate}
            getLabel={(v) => `${v.toFixed(1)}`}
            title="Average Stroke Rate"
            unit="strokes per minute (most recent 10)"
            color={colors.primary}
          />

          {/* Duration chart */}
          <BarChart
            sessions={sessions}
            getValue={(s) => s.summary.duration}
            getLabel={(v) => formatDuration(v)}
            title="Session Duration"
            unit="hh:mm (most recent 10)"
            color="#16a34a"
          />

          {/* Stroke count chart */}
          <BarChart
            sessions={sessions}
            getValue={(s) => s.summary.strokeCount}
            getLabel={(v) => v.toLocaleString()}
            title="Stroke Count"
            unit="total strokes (most recent 10)"
            color="#9333ea"
          />

          {/* Rest fraction chart */}
          <BarChart
            sessions={sessions}
            getValue={(s) => s.summary.restFraction}
            getLabel={(v) => `${Math.round(v * 100)}%`}
            title="Rest Fraction"
            unit="% of session at rest (most recent 10)"
            color="#ea580c"
          />
        </View>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    paddingHorizontal: 20,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: {
    fontSize: 28,
    fontFamily: "Inter_700Bold",
  },
  headerSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    marginTop: 2,
  },
  body: { padding: 16, gap: 12 },
  statRow: {
    flexDirection: "row",
    gap: 8,
  },
  statCard: {
    flex: 1,
    alignItems: "center",
    padding: 10,
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statValue: {
    fontSize: 18,
    fontFamily: "Inter_700Bold",
  },
  statLabel: {
    fontSize: 9,
    fontFamily: "Inter_500Medium",
    textTransform: "uppercase",
    letterSpacing: 0.5,
    textAlign: "center",
  },
  statSub: {
    fontSize: 10,
    fontFamily: "Inter_400Regular",
  },
  chartCard: {
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  chartTitle: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  chartUnit: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
    marginTop: 10,
  },
  barRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  barLabel: {
    width: 90,
    fontSize: 11,
    fontFamily: "Inter_400Regular",
  },
  barTrack: {
    flex: 1,
    height: 18,
    borderRadius: 3,
    overflow: "hidden",
  },
  barFill: {
    height: "100%",
  },
  barValue: {
    width: 48,
    textAlign: "right",
    fontSize: 12,
    fontFamily: "Inter_600SemiBold",
  },
  empty: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 80,
    paddingHorizontal: 40,
    gap: 12,
  },
  emptyIcon: {
    width: 72,
    height: 72,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 18,
    fontFamily: "Inter_600SemiBold",
    textAlign: "center",
  },
  emptyText: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    lineHeight: 20,
  },
});
