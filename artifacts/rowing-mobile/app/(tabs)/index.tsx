import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useFocusEffect } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  Alert,
  FlatList,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { formatDuration } from "@/lib/analysis";
import { deleteSession, loadSessions, StoredSession } from "@/lib/storage";

function Sparkline({
  data,
  color,
  height = 32,
}: {
  data: { t: number; v: number }[];
  color: string;
  height?: number;
}) {
  if (!data.length) return null;
  const max = Math.max(...data.map((d) => d.v), 0.001);
  const displayData = data.slice(0, 80);
  return (
    <View style={{ flexDirection: "row", alignItems: "flex-end", height, gap: 1 }}>
      {displayData.map((d, i) => (
        <View
          key={i}
          style={{
            flex: 1,
            height: Math.max(1, (d.v / max) * height),
            backgroundColor: color,
            opacity: 0.65,
            borderRadius: 1,
          }}
        />
      ))}
    </View>
  );
}

function SessionCard({
  session,
  onDelete,
}: {
  session: StoredSession;
  onDelete: () => void;
}) {
  const colors = useColors();
  const date = new Date(session.uploadedAt);
  const dateStr = date.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const timeStr = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });

  const handleLongPress = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    Alert.alert("Delete Session", `Remove "${session.fileName.replace(/\.[^/.]+$/, "")}"?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Delete",
        style: "destructive",
        onPress: onDelete,
      },
    ]);
  };

  return (
    <TouchableOpacity
      onLongPress={handleLongPress}
      activeOpacity={0.8}
      style={[
        styles.card,
        {
          backgroundColor: colors.card,
          borderColor: colors.border,
          borderRadius: colors.radius + 4,
        },
      ]}
    >
      <View style={styles.cardHeader}>
        <View style={styles.cardTitleRow}>
          <Text
            style={[styles.cardTitle, { color: colors.foreground }]}
            numberOfLines={1}
          >
            {session.fileName.replace(/\.[^/.]+$/, "")}
          </Text>
          <Text style={[styles.cardDate, { color: colors.mutedForeground }]}>
            {dateStr} · {timeStr}
          </Text>
        </View>
        <View
          style={[
            styles.boatChip,
            { backgroundColor: colors.accent, borderRadius: colors.radius },
          ]}
        >
          <Text style={[styles.boatChipText, { color: colors.accentForeground }]}>
            {session.boatClass}
          </Text>
        </View>
      </View>

      {session.waveform.length > 0 && (
        <View style={{ marginBottom: 12 }}>
          <Sparkline data={session.waveform} color={colors.primary} height={36} />
        </View>
      )}

      <View style={styles.metricsRow}>
        <View style={styles.metric}>
          <Feather name="clock" size={12} color={colors.mutedForeground} />
          <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>
            Duration
          </Text>
          <Text style={[styles.metricValue, { color: colors.foreground }]}>
            {formatDuration(session.summary.duration)}
          </Text>
        </View>
        <View style={[styles.metricDivider, { backgroundColor: colors.border }]} />
        <View style={styles.metric}>
          <Feather name="activity" size={12} color={colors.mutedForeground} />
          <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>
            Strokes
          </Text>
          <Text style={[styles.metricValue, { color: colors.foreground }]}>
            {session.summary.strokeCount.toLocaleString()}
          </Text>
        </View>
        <View style={[styles.metricDivider, { backgroundColor: colors.border }]} />
        <View style={styles.metric}>
          <Feather name="trending-up" size={12} color={colors.mutedForeground} />
          <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>
            Avg Rate
          </Text>
          <Text style={[styles.metricValue, { color: colors.primary }]}>
            {session.summary.avgRate.toFixed(1)}
            <Text style={[styles.metricUnit, { color: colors.mutedForeground }]}>
              {" "}spm
            </Text>
          </Text>
        </View>
        <View style={[styles.metricDivider, { backgroundColor: colors.border }]} />
        <View style={styles.metric}>
          <Feather name="pause" size={12} color={colors.mutedForeground} />
          <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>
            Rest
          </Text>
          <Text style={[styles.metricValue, { color: colors.foreground }]}>
            {Math.round(session.summary.restFraction * 100)}%
          </Text>
        </View>
      </View>

      {session.description ? (
        <Text
          style={[
            styles.description,
            { color: colors.mutedForeground, borderLeftColor: colors.primary },
          ]}
          numberOfLines={2}
        >
          {session.description}
        </Text>
      ) : null}
    </TouchableOpacity>
  );
}

export default function SessionsScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const [sessions, setSessions] = useState<StoredSession[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  const loadData = useCallback(async () => {
    const data = await loadSessions();
    setSessions(data);
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadData();
    }, [loadData])
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    await loadData();
    setRefreshing(false);
  };

  const handleDelete = async (id: string) => {
    await deleteSession(id);
    setSessions((prev) => prev.filter((s) => s.id !== id));
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const isWeb = Platform.OS === "web";
  const topPad = isWeb ? 67 : insets.top;
  const bottomPad = isWeb ? 34 : insets.bottom;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View
        style={[
          styles.header,
          {
            paddingTop: topPad + 12,
            backgroundColor: colors.background,
            borderBottomColor: colors.border,
          },
        ]}
      >
        <Text style={[styles.headerTitle, { color: colors.foreground }]}>
          Sessions
        </Text>
        <Text style={[styles.headerSub, { color: colors.mutedForeground }]}>
          {sessions.length > 0
            ? `${sessions.length} session${sessions.length === 1 ? "" : "s"}`
            : "No sessions yet"}
        </Text>
      </View>

      <FlatList
        data={sessions}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[
          styles.list,
          { paddingBottom: bottomPad + 100 },
        ]}
        scrollEnabled={!!sessions.length}
        refreshing={refreshing}
        onRefresh={handleRefresh}
        ListEmptyComponent={
          <View style={styles.empty}>
            <View
              style={[
                styles.emptyIcon,
                { backgroundColor: colors.muted, borderRadius: 40 },
              ]}
            >
              <Feather name="upload-cloud" size={32} color={colors.mutedForeground} />
            </View>
            <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
              No sessions yet
            </Text>
            <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
              Upload your first NK SpeedCoach file from the Upload tab to get started.
            </Text>
          </View>
        }
        renderItem={({ item }) => (
          <SessionCard
            session={item}
            onDelete={() => handleDelete(item.id)}
          />
        )}
      />
    </View>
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
  list: {
    padding: 16,
    gap: 12,
  },
  card: {
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    marginBottom: 4,
  },
  cardHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-start",
    marginBottom: 12,
    gap: 8,
  },
  cardTitleRow: { flex: 1 },
  cardTitle: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    marginBottom: 2,
  },
  cardDate: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
  },
  boatChip: {
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  boatChipText: {
    fontSize: 11,
    fontFamily: "Inter_500Medium",
  },
  metricsRow: {
    flexDirection: "row",
    alignItems: "center",
  },
  metric: {
    flex: 1,
    alignItems: "center",
    gap: 2,
  },
  metricLabel: {
    fontSize: 10,
    fontFamily: "Inter_400Regular",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  metricValue: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
  },
  metricUnit: {
    fontSize: 11,
    fontFamily: "Inter_400Regular",
  },
  metricDivider: {
    width: StyleSheet.hairlineWidth,
    height: 32,
  },
  description: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    fontStyle: "italic",
    marginTop: 10,
    paddingLeft: 8,
    borderLeftWidth: 2,
    lineHeight: 18,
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
