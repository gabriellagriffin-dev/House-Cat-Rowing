import { Feather } from "@expo/vector-icons";
import * as DocumentPicker from "expo-document-picker";
import * as FileSystem from "expo-file-system";
import * as Haptics from "expo-haptics";
import React, { useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useColors } from "@/hooks/useColors";
import { analyzeData, formatDuration, parseExcelBase64 } from "@/lib/analysis";
import { saveSession, StoredSession } from "@/lib/storage";

const BOAT_CLASSES = ["1x", "2x", "4x", "4-", "8+", "2-", "4+"] as const;
type BoatClass = (typeof BOAT_CLASSES)[number];

export default function UploadScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();

  const [fileName, setFileName] = useState<string | null>(null);
  const [fileBase64, setFileBase64] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [boatClass, setBoatClass] = useState<BoatClass>("1x");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<{
    session: StoredSession;
  } | null>(null);
  const [saved, setSaved] = useState(false);

  const isWeb = Platform.OS === "web";
  const topPad = isWeb ? 67 : insets.top;
  const bottomPad = isWeb ? 34 : insets.bottom;

  const handlePickFile = async () => {
    try {
      const res = await DocumentPicker.getDocumentAsync({
        type: [
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          "application/vnd.ms-excel",
          "application/octet-stream",
          "*/*",
        ],
        copyToCacheDirectory: true,
      });

      if (res.canceled || !res.assets?.length) return;

      const file = res.assets[0];
      const ext = file.name.split(".").pop()?.toLowerCase();
      if (ext !== "xlsx" && ext !== "xls") {
        Alert.alert(
          "Unsupported file",
          "Please select an Excel file (.xlsx or .xls) exported from your NK SpeedCoach."
        );
        return;
      }

      setFileName(file.name);
      setResult(null);
      setSaved(false);

      const base64 = await FileSystem.readAsStringAsync(file.uri, {
        encoding: FileSystem.EncodingType.Base64,
      });
      setFileBase64(base64);
    } catch {
      Alert.alert("Error", "Could not read the file.");
    }
  };

  const handleAnalyze = async () => {
    if (!fileBase64 || !fileName) return;
    setLoading(true);
    setSaved(false);
    setResult(null);

    // Yield to UI before blocking parse
    await new Promise((r) => setTimeout(r, 50));

    try {
      const { data, deviceLabels } = parseExcelBase64(fileBase64);
      const analysis = analyzeData(data);

      const id =
        Date.now().toString() + Math.random().toString(36).substr(2, 9);

      const session: StoredSession = {
        id,
        fileName,
        description: description.trim(),
        boatClass,
        uploadedAt: new Date().toISOString(),
        deviceLabels,
        summary: analysis.summary,
        waveform: analysis.waveform,
      };

      setResult({ session });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      Alert.alert(
        "Analysis failed",
        `${msg}\n\nMake sure the file is a valid NK SpeedCoach Excel export.`
      );
    } finally {
      setLoading(false);
    }
  };

  const handleSave = async () => {
    if (!result) return;
    await saveSession(result.session);
    setSaved(true);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
  };

  const handleReset = () => {
    setFileName(null);
    setFileBase64(null);
    setDescription("");
    setBoatClass("1x");
    setResult(null);
    setSaved(false);
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={{ paddingBottom: bottomPad + 100 }}
      keyboardShouldPersistTaps="handled"
    >
      <View
        style={[
          styles.header,
          { paddingTop: topPad + 12, borderBottomColor: colors.border },
        ]}
      >
        <Text style={[styles.headerTitle, { color: colors.foreground }]}>
          Upload
        </Text>
        <Text style={[styles.headerSub, { color: colors.mutedForeground }]}>
          NK SpeedCoach Excel export
        </Text>
      </View>

      <View style={styles.body}>
        {/* Info callout */}
        <View
          style={[
            styles.callout,
            {
              backgroundColor: colors.accent,
              borderColor: colors.primary + "40",
              borderRadius: colors.radius + 2,
            },
          ]}
        >
          <Feather name="info" size={14} color={colors.primary} style={{ marginTop: 1 }} />
          <Text style={[styles.calloutText, { color: colors.accentForeground }]}>
            Stroke Coach (boat sensor) is used for stroke rate and rest detection. Oar sensor drives angle analysis.
          </Text>
        </View>

        {/* File picker */}
        <TouchableOpacity
          onPress={handlePickFile}
          activeOpacity={0.75}
          style={[
            styles.dropZone,
            {
              borderColor: fileName ? colors.primary : colors.border,
              backgroundColor: fileName ? colors.accent : colors.card,
              borderRadius: colors.radius + 4,
            },
          ]}
        >
          <Feather
            name="upload-cloud"
            size={32}
            color={fileName ? colors.primary : colors.mutedForeground}
          />
          <Text
            style={[
              styles.dropZoneTitle,
              { color: fileName ? colors.primary : colors.foreground },
            ]}
          >
            {fileName ? fileName.replace(/\.[^/.]+$/, "") : "Select Excel file"}
          </Text>
          <Text style={[styles.dropZoneSub, { color: colors.mutedForeground }]}>
            {fileName ? "Tap to change file" : ".xlsx or .xls from NK SpeedCoach"}
          </Text>
        </TouchableOpacity>

        {/* Boat class */}
        <View
          style={[
            styles.section,
            { backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius + 2 },
          ]}
        >
          <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>
            BOAT CLASS
          </Text>
          <View style={styles.boatGrid}>
            {BOAT_CLASSES.map((bc) => (
              <TouchableOpacity
                key={bc}
                onPress={() => setBoatClass(bc)}
                style={[
                  styles.boatChip,
                  {
                    backgroundColor:
                      boatClass === bc ? colors.primary : colors.muted,
                    borderRadius: colors.radius,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.boatChipText,
                    {
                      color:
                        boatClass === bc
                          ? colors.primaryForeground
                          : colors.mutedForeground,
                    },
                  ]}
                >
                  {bc}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* Description */}
        <View
          style={[
            styles.section,
            { backgroundColor: colors.card, borderColor: colors.border, borderRadius: colors.radius + 2 },
          ]}
        >
          <Text style={[styles.sectionLabel, { color: colors.mutedForeground }]}>
            NOTES (OPTIONAL)
          </Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="e.g. 3x10 min steady state, light wind"
            placeholderTextColor={colors.mutedForeground}
            multiline
            numberOfLines={3}
            style={[
              styles.textInput,
              {
                color: colors.foreground,
                borderColor: colors.border,
                backgroundColor: colors.background,
                borderRadius: colors.radius,
              },
            ]}
          />
        </View>

        {/* Analyze button */}
        <TouchableOpacity
          onPress={handleAnalyze}
          disabled={!fileBase64 || loading}
          activeOpacity={0.8}
          style={[
            styles.analyzeBtn,
            {
              backgroundColor: fileBase64 ? colors.primary : colors.muted,
              borderRadius: colors.radius + 2,
              opacity: !fileBase64 || loading ? 0.6 : 1,
            },
          ]}
        >
          {loading ? (
            <ActivityIndicator color="#fff" size="small" />
          ) : (
            <Feather name="zap" size={18} color={fileBase64 ? "#fff" : colors.mutedForeground} />
          )}
          <Text
            style={[
              styles.analyzeBtnText,
              { color: fileBase64 ? "#fff" : colors.mutedForeground },
            ]}
          >
            {loading ? "Analysing…" : "Analyse"}
          </Text>
        </TouchableOpacity>

        {/* Results */}
        {result && (
          <View
            style={[
              styles.resultsCard,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                borderRadius: colors.radius + 4,
              },
            ]}
          >
            <Text style={[styles.resultsTitle, { color: colors.foreground }]}>
              Results
            </Text>
            <View style={styles.resultsGrid}>
              <ResultTile
                label="Duration"
                value={formatDuration(result.session.summary.duration)}
                icon="clock"
                colors={colors}
              />
              <ResultTile
                label="Strokes"
                value={result.session.summary.strokeCount.toLocaleString()}
                icon="activity"
                colors={colors}
              />
              <ResultTile
                label="Avg Rate"
                value={`${result.session.summary.avgRate.toFixed(1)} spm`}
                icon="trending-up"
                colors={colors}
                highlight
              />
              <ResultTile
                label="Rest"
                value={`${Math.round(result.session.summary.restFraction * 100)}%`}
                icon="pause"
                colors={colors}
              />
            </View>

            {saved ? (
              <View
                style={[
                  styles.savedBadge,
                  {
                    backgroundColor: colors.success + "22",
                    borderRadius: colors.radius,
                    borderColor: colors.success + "40",
                  },
                ]}
              >
                <Feather name="check-circle" size={16} color={colors.success} />
                <Text style={[styles.savedText, { color: colors.success }]}>
                  Saved to Sessions
                </Text>
              </View>
            ) : (
              <View style={styles.resultActions}>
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
                <TouchableOpacity
                  onPress={handleReset}
                  activeOpacity={0.7}
                  style={[
                    styles.discardBtn,
                    {
                      borderColor: colors.border,
                      borderRadius: colors.radius + 2,
                    },
                  ]}
                >
                  <Text style={[styles.discardBtnText, { color: colors.mutedForeground }]}>
                    Discard
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          </View>
        )}

        {saved && (
          <TouchableOpacity
            onPress={handleReset}
            activeOpacity={0.7}
            style={{ alignItems: "center", paddingVertical: 8 }}
          >
            <Text style={[styles.uploadAnother, { color: colors.primary }]}>
              Upload another session
            </Text>
          </TouchableOpacity>
        )}
      </View>
    </ScrollView>
  );
}

function ResultTile({
  label,
  value,
  icon,
  colors,
  highlight = false,
}: {
  label: string;
  value: string;
  icon: keyof typeof Feather.glyphMap;
  colors: ReturnType<typeof useColors>;
  highlight?: boolean;
}) {
  return (
    <View
      style={[
        styles.resultTile,
        {
          backgroundColor: highlight ? colors.accent : colors.muted,
          borderRadius: colors.radius + 2,
        },
      ]}
    >
      <Feather name={icon} size={14} color={highlight ? colors.primary : colors.mutedForeground} />
      <Text style={[styles.resultTileLabel, { color: colors.mutedForeground }]}>
        {label}
      </Text>
      <Text
        style={[
          styles.resultTileValue,
          { color: highlight ? colors.primary : colors.foreground },
        ]}
      >
        {value}
      </Text>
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
  body: {
    padding: 16,
    gap: 12,
  },
  callout: {
    flexDirection: "row",
    gap: 10,
    padding: 12,
    borderWidth: 1,
  },
  calloutText: {
    flex: 1,
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    lineHeight: 19,
  },
  dropZone: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 36,
    paddingHorizontal: 20,
    borderWidth: 1.5,
    borderStyle: "dashed",
    gap: 8,
  },
  dropZoneTitle: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
    textAlign: "center",
  },
  dropZoneSub: {
    fontSize: 13,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
  },
  section: {
    padding: 14,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  sectionLabel: {
    fontSize: 10,
    fontFamily: "Inter_600SemiBold",
    letterSpacing: 1,
    textTransform: "uppercase",
  },
  boatGrid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  boatChip: {
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  boatChipText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  textInput: {
    padding: 10,
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    borderWidth: 1,
    minHeight: 70,
    textAlignVertical: "top",
    lineHeight: 20,
  },
  analyzeBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 14,
  },
  analyzeBtnText: {
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  resultsCard: {
    padding: 16,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 14,
  },
  resultsTitle: {
    fontSize: 16,
    fontFamily: "Inter_700Bold",
  },
  resultsGrid: {
    flexDirection: "row",
    gap: 8,
  },
  resultTile: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 10,
    gap: 4,
  },
  resultTileLabel: {
    fontSize: 10,
    fontFamily: "Inter_400Regular",
    textTransform: "uppercase",
    letterSpacing: 0.5,
  },
  resultTileValue: {
    fontSize: 14,
    fontFamily: "Inter_700Bold",
    textAlign: "center",
  },
  savedBadge: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 10,
    borderWidth: 1,
  },
  savedText: {
    fontSize: 14,
    fontFamily: "Inter_600SemiBold",
  },
  resultActions: {
    gap: 8,
  },
  saveBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingVertical: 12,
  },
  saveBtnText: {
    fontSize: 15,
    fontFamily: "Inter_600SemiBold",
    color: "#fff",
  },
  discardBtn: {
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 10,
    borderWidth: 1,
  },
  discardBtnText: {
    fontSize: 14,
    fontFamily: "Inter_500Medium",
  },
  uploadAnother: {
    fontSize: 14,
    fontFamily: "Inter_500Medium",
  },
});
