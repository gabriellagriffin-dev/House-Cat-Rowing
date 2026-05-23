import { useAuth } from "@clerk/expo";
import { Feather } from "@expo/vector-icons";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as Haptics from "expo-haptics";
import { useFocusEffect } from "expo-router";
import React, { useCallback, useMemo, useState } from "react";
import {
  Alert,
  FlatList,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { formatDuration } from "@/lib/analysis";
import {
  deleteServerSession,
  extractBoatClass,
  extractSummary,
  listServerSessions,
  type ServerSession,
} from "@/lib/api";
import { deleteSession, loadSessions, StoredSession } from "@/lib/storage";

/**
 * A unified row we can render in the FlatList regardless of where the
 * workout came from. Server rows lack a raw waveform (the server never
 * stores it) so the sparkline only appears for local rows.
 */
type UnifiedSession = {
  id: string;
  origin: "local" | "server";
  fileName: string;
  description: string;
  boatClass: string;
  uploadedAt: string;
  visibility?: "private" | "team";
  summary: {
    duration?: number;
    strokeCount?: number;
    avgRate?: number;
    restFraction?: number;
  };
  waveform: { t: number; v: number }[];
};

function toUnifiedLocal(s: StoredSession): UnifiedSession {
  return {
    id: `local:${s.id}`,
    origin: "local",
    fileName: s.fileName,
    description: s.description,
    boatClass: s.boatClass,
    uploadedAt: s.uploadedAt,
    summary: s.summary,
    waveform: s.waveform,
  };
}

function toUnifiedServer(s: ServerSession): UnifiedSession {
  return {
    id: `server:${s.id}`,
    origin: "server",
    fileName: s.fileName,
    description: s.description,
    boatClass: extractBoatClass(s),
    uploadedAt: s.createdAt,
    visibility: s.visibility,
    summary: extractSummary(s),
    waveform: [],
  };
}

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
  session: UnifiedSession;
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
    const where =
      session.origin === "server" ? "from your account" : "on this device";
    Alert.alert(
      "Delete workout",
      `Remove "${session.fileName.replace(/\.[^/.]+$/, "")}" ${where}?`,
      [
        { text: "Cancel", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: onDelete },
      ],
    );
  };

  const fmt = (n: number | undefined, digits = 0) =>
    n == null || !Number.isFinite(n) ? "—" : n.toFixed(digits);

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
        <View style={{ alignItems: "flex-end", gap: 4 }}>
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
          <View style={[styles.originChip, { borderColor: colors.border }]}>
            <Feather
              name={session.origin === "server" ? "cloud" : "smartphone"}
              size={9}
              color={colors.mutedForeground}
            />
            <Text style={[styles.originChipText, { color: colors.mutedForeground }]}>
              {session.origin === "server" ? "Cloud" : "On device"}
            </Text>
          </View>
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
            {session.summary.duration != null
              ? formatDuration(session.summary.duration)
              : "—"}
          </Text>
        </View>
        <View style={[styles.metricDivider, { backgroundColor: colors.border }]} />
        <View style={styles.metric}>
          <Feather name="activity" size={12} color={colors.mutedForeground} />
          <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>
            Strokes
          </Text>
          <Text style={[styles.metricValue, { color: colors.foreground }]}>
            {session.summary.strokeCount != null
              ? session.summary.strokeCount.toLocaleString()
              : "—"}
          </Text>
        </View>
        <View style={[styles.metricDivider, { backgroundColor: colors.border }]} />
        <View style={styles.metric}>
          <Feather name="trending-up" size={12} color={colors.mutedForeground} />
          <Text style={[styles.metricLabel, { color: colors.mutedForeground }]}>
            Avg Rate
          </Text>
          <Text style={[styles.metricValue, { color: colors.primary }]}>
            {fmt(session.summary.avgRate, 1)}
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
            {session.summary.restFraction != null
              ? `${Math.round(session.summary.restFraction * 100)}%`
              : "—"}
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
  const { isSignedIn } = useAuth();
  const queryClient = useQueryClient();
  const [localSessions, setLocalSessions] = useState<StoredSession[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  // Server sessions are gated on auth — we don't fetch when signed out
  // (the AuthGuard usually prevents that anyway, but be defensive).
  const serverQuery = useQuery({
    queryKey: ["sessions", "server"],
    queryFn: listServerSessions,
    enabled: !!isSignedIn,
    staleTime: 30_000,
  });

  const loadLocal = useCallback(async () => {
    const data = await loadSessions();
    setLocalSessions(data);
  }, []);

  useFocusEffect(
    useCallback(() => {
      loadLocal();
      if (isSignedIn) serverQuery.refetch();
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [loadLocal, isSignedIn]),
  );

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      // allSettled so a cloud failure doesn't abort the local reload
      // (and so the catch block isn't needed for the common case).
      await Promise.allSettled([
        loadLocal(),
        isSignedIn ? serverQuery.refetch() : Promise.resolve(),
      ]);
    } finally {
      // Always release the spinner, even if something above throws.
      setRefreshing(false);
    }
  };

  const handleDelete = async (session: UnifiedSession) => {
    try {
      if (session.origin === "server") {
        const realId = session.id.replace(/^server:/, "");
        await deleteServerSession(realId);
        queryClient.invalidateQueries({ queryKey: ["sessions", "server"] });
      } else {
        const realId = session.id.replace(/^local:/, "");
        await deleteSession(realId);
        setLocalSessions((prev) => prev.filter((s) => s.id !== realId));
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Please try again.";
      Alert.alert("Delete failed", message);
    }
  };

  // Merge + dedupe (same id across both stores → prefer server) and sort
  // newest-first by upload time.
  const sessions = useMemo<UnifiedSession[]>(() => {
    const server = (serverQuery.data ?? []).map(toUnifiedServer);
    const serverRawIds = new Set(
      (serverQuery.data ?? []).map((s) => s.id),
    );
    const local = localSessions
      .filter((s) => !serverRawIds.has(s.id))
      .map(toUnifiedLocal);
    return [...server, ...local].sort(
      (a, b) =>
        new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime(),
    );
  }, [serverQuery.data, localSessions]);

  const isWeb = Platform.OS === "web";
  const topPad = isWeb ? 67 : insets.top;
  const bottomPad = isWeb ? 34 : insets.bottom;
  const serverError = serverQuery.error;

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
            ? `${sessions.length} workout${sessions.length === 1 ? "" : "s"} • pull to refresh`
            : serverQuery.isLoading
              ? "Loading your workouts…"
              : "No workouts yet"}
        </Text>
        {serverError ? (
          <Text
            style={[styles.headerSub, { color: colors.destructive, marginTop: 4 }]}
          >
            Couldn't sync from cloud. Pull to retry.
          </Text>
        ) : null}
      </View>

      <FlatList
        data={sessions}
        keyExtractor={(item) => item.id}
        contentContainerStyle={[styles.list, { paddingBottom: bottomPad + 100 }]}
        scrollEnabled={!!sessions.length}
        refreshing={refreshing}
        onRefresh={handleRefresh}
        ListEmptyComponent={
          serverQuery.isLoading ? null : (
            <View style={styles.empty}>
              <View
                style={[
                  styles.emptyIcon,
                  { backgroundColor: colors.muted, borderRadius: 40 },
                ]}
              >
                <Feather
                  name="upload-cloud"
                  size={32}
                  color={colors.mutedForeground}
                />
              </View>
              <Text style={[styles.emptyTitle, { color: colors.foreground }]}>
                No workouts yet
              </Text>
              <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
                Upload a workout on the website at house-cat-rowing.replit.app
                or use the Upload tab — they'll show up here.
              </Text>
            </View>
          )
        }
        renderItem={({ item }) => (
          <SessionCard session={item} onDelete={() => handleDelete(item)} />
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
  originChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 4,
  },
  originChipText: {
    fontSize: 9,
    fontFamily: "Inter_500Medium",
    textTransform: "uppercase",
    letterSpacing: 0.4,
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
