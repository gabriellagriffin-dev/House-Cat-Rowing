import { useAuth, useUser } from "@clerk/expo";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import { useFocusEffect, useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { clearAll, loadSessions } from "@/lib/storage";

function SettingsRow({
  icon,
  label,
  sublabel,
  onPress,
  destructive = false,
  showChevron = true,
}: {
  icon: keyof typeof Feather.glyphMap;
  label: string;
  sublabel?: string;
  onPress?: () => void;
  destructive?: boolean;
  showChevron?: boolean;
}) {
  const colors = useColors();
  const color = destructive ? colors.destructive : colors.foreground;
  return (
    <TouchableOpacity
      onPress={onPress}
      disabled={!onPress}
      activeOpacity={onPress ? 0.6 : 1}
      style={[styles.row, { borderBottomColor: colors.border }]}
    >
      <View
        style={[
          styles.rowIcon,
          {
            backgroundColor: destructive ? colors.destructive + "18" : colors.muted,
            borderRadius: 8,
          },
        ]}
      >
        <Feather name={icon} size={16} color={color} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={[styles.rowLabel, { color }]}>{label}</Text>
        {sublabel && (
          <Text style={[styles.rowSub, { color: colors.mutedForeground }]}>
            {sublabel}
          </Text>
        )}
      </View>
      {showChevron && onPress && (
        <Feather name="chevron-right" size={16} color={colors.mutedForeground} />
      )}
    </TouchableOpacity>
  );
}

export default function ProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { signOut } = useAuth();
  const { user } = useUser();
  const [sessionCount, setSessionCount] = useState(0);

  // Confirm-and-sign-out flow. After signing out Clerk clears the session
  // cookie and the auth guard on (tabs) will bounce us to (auth)/sign-in,
  // but we also explicitly route there so there's no flicker on web.
  const handleSignOut = () => {
    Alert.alert("Sign out", "You'll need to sign back in to access your account.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Sign out",
        style: "destructive",
        onPress: async () => {
          try {
            await signOut();
            router.replace("/(auth)/sign-in");
          } catch (err) {
            const message = err instanceof Error ? err.message : "Please try again.";
            Alert.alert("Sign out failed", message);
          }
        },
      },
    ]);
  };

  useFocusEffect(
    useCallback(() => {
      loadSessions().then((s) => setSessionCount(s.length));
    }, [])
  );

  const isWeb = Platform.OS === "web";
  const topPad = isWeb ? 67 : insets.top;
  const bottomPad = isWeb ? 34 : insets.bottom;

  const handleClearData = () => {
    Alert.alert(
      "Clear all sessions",
      `This will permanently delete all ${sessionCount} session${sessionCount === 1 ? "" : "s"} from this device. This cannot be undone.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete all",
          style: "destructive",
          onPress: async () => {
            await clearAll();
            setSessionCount(0);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
          },
        },
      ]
    );
  };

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
          Profile
        </Text>
      </View>

      {/* App info */}
      <View style={styles.appInfo}>
        <View
          style={[
            styles.appIconWrap,
            { backgroundColor: colors.primary, borderRadius: 20 },
          ]}
        >
          <Feather name="activity" size={32} color="#fff" />
        </View>
        <Text style={[styles.appName, { color: colors.foreground }]}>
          House Cat Rowing
        </Text>
        <Text style={[styles.appSub, { color: colors.mutedForeground }]}>
          NK SpeedCoach data analysis
        </Text>
      </View>

      {/* Stats */}
      <View
        style={[
          styles.statsRow,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
            borderRadius: colors.radius + 4,
            marginHorizontal: 16,
            marginBottom: 4,
          },
        ]}
      >
        <View style={styles.statItem}>
          <Text style={[styles.statValue, { color: colors.primary }]}>
            {sessionCount}
          </Text>
          <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>
            Sessions
          </Text>
        </View>
        <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
        <View style={styles.statItem}>
          <Text style={[styles.statValue, { color: colors.primary }]}>Local</Text>
          <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>
            Storage
          </Text>
        </View>
        <View style={[styles.statDivider, { backgroundColor: colors.border }]} />
        <View style={styles.statItem}>
          <Text style={[styles.statValue, { color: colors.primary }]}>1.0</Text>
          <Text style={[styles.statLabel, { color: colors.mutedForeground }]}>
            Version
          </Text>
        </View>
      </View>

      {/* Account section — shows the signed-in identity + sign-out. */}
      <View style={[styles.section, { marginTop: 12 }]}>
        <Text style={[styles.sectionTitle, { color: colors.mutedForeground }]}>
          ACCOUNT
        </Text>
        <View
          style={[
            styles.sectionCard,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              borderRadius: colors.radius + 2,
            },
          ]}
        >
          <SettingsRow
            icon="user"
            label={user?.primaryEmailAddress?.emailAddress ?? user?.username ?? "Signed in"}
            sublabel={user?.fullName ? user.fullName : "Tap sign out to switch accounts"}
            showChevron={false}
          />
          <SettingsRow
            icon="log-out"
            label="Sign out"
            sublabel="End this session on this device"
            onPress={handleSignOut}
            destructive
          />
        </View>
      </View>

      {/* Sections */}
      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.mutedForeground }]}>
          DATA
        </Text>
        <View
          style={[
            styles.sectionCard,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              borderRadius: colors.radius + 2,
            },
          ]}
        >
          <SettingsRow
            icon="database"
            label="Sessions on device"
            sublabel={`${sessionCount} session${sessionCount === 1 ? "" : "s"} stored locally`}
            showChevron={false}
          />
          <SettingsRow
            icon="trash-2"
            label="Clear all sessions"
            sublabel="Remove all data from this device"
            onPress={sessionCount > 0 ? handleClearData : undefined}
            destructive
            showChevron={sessionCount > 0}
          />
        </View>
      </View>

      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.mutedForeground }]}>
          HOW IT WORKS
        </Text>
        <View
          style={[
            styles.infoCard,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              borderRadius: colors.radius + 2,
            },
          ]}
        >
          <InfoRow
            icon="cpu"
            title="On-device analysis"
            body="All processing happens on your phone — raw data never leaves your device."
            colors={colors}
          />
          <View style={[styles.infoDivider, { backgroundColor: colors.border }]} />
          <InfoRow
            icon="wind"
            title="Boat sensor = Stroke Coach"
            body="Stroke Coach (s1) is used for stroke rate detection and identifying rest periods. The oar sensor (s2) provides angle data."
            colors={colors}
          />
          <View style={[styles.infoDivider, { backgroundColor: colors.border }]} />
          <InfoRow
            icon="watch"
            title="Garmin sync"
            body="Use the web app at rowinganalyzer.replit.app to attach Garmin FIT data (heart rate, GPS pace) to your sessions."
            colors={colors}
          />
        </View>
      </View>

      <View style={styles.section}>
        <Text style={[styles.sectionTitle, { color: colors.mutedForeground }]}>
          SUPPORTED FILES
        </Text>
        <View
          style={[
            styles.infoCard,
            {
              backgroundColor: colors.card,
              borderColor: colors.border,
              borderRadius: colors.radius + 2,
            },
          ]}
        >
          <InfoRow
            icon="file-text"
            title=".xlsx / .xls"
            body="Excel exports from NK SpeedCoach. Both interleaved (single boat+oar file) and single-sheet formats supported."
            colors={colors}
          />
        </View>
      </View>
    </ScrollView>
  );
}

function InfoRow({
  icon,
  title,
  body,
  colors,
}: {
  icon: keyof typeof Feather.glyphMap;
  title: string;
  body: string;
  colors: ReturnType<typeof useColors>;
}) {
  return (
    <View style={styles.infoRow}>
      <Feather name={icon} size={16} color={colors.primary} style={{ marginTop: 1 }} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.infoTitle, { color: colors.foreground }]}>{title}</Text>
        <Text style={[styles.infoBody, { color: colors.mutedForeground }]}>{body}</Text>
      </View>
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
  appInfo: {
    alignItems: "center",
    paddingVertical: 28,
    gap: 6,
  },
  appIconWrap: {
    width: 72,
    height: 72,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  appName: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
  },
  appSub: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
  },
  statsRow: {
    flexDirection: "row",
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
  },
  statItem: { flex: 1, alignItems: "center", gap: 2 },
  statValue: { fontSize: 20, fontFamily: "Inter_700Bold" },
  statLabel: { fontSize: 11, fontFamily: "Inter_400Regular" },
  statDivider: { width: StyleSheet.hairlineWidth, marginVertical: 4 },
  section: { paddingHorizontal: 16, marginBottom: 8 },
  sectionTitle: {
    fontSize: 11,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 1,
    textTransform: "uppercase",
    marginBottom: 8,
    marginLeft: 4,
  },
  sectionCard: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    padding: 12,
    gap: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  rowIcon: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  rowLabel: {
    fontSize: 15,
    fontFamily: "Inter_500Medium",
  },
  rowSub: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    marginTop: 1,
  },
  infoCard: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
  },
  infoRow: {
    flexDirection: "row",
    gap: 12,
    padding: 14,
  },
  infoDivider: {
    height: StyleSheet.hairlineWidth,
    marginHorizontal: 14,
  },
  infoTitle: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
    marginBottom: 3,
  },
  infoBody: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    lineHeight: 19,
  },
});
