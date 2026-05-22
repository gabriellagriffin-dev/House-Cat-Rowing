import AsyncStorage from "@react-native-async-storage/async-storage";

export interface StoredSession {
  id: string;
  fileName: string;
  description: string;
  boatClass: string;
  uploadedAt: string;
  deviceLabels: [string, string];
  summary: {
    duration: number;
    strokeCount: number;
    avgRate: number;
    restFraction: number;
  };
  waveform: { t: number; v: number }[];
}

const KEY = "rowing_sessions_v2";

export async function loadSessions(): Promise<StoredSession[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as StoredSession[]) : [];
  } catch {
    return [];
  }
}

export async function saveSession(session: StoredSession): Promise<void> {
  const existing = await loadSessions();
  const updated = [session, ...existing.filter((s) => s.id !== session.id)];
  await AsyncStorage.setItem(KEY, JSON.stringify(updated));
}

export async function deleteSession(id: string): Promise<void> {
  const existing = await loadSessions();
  const updated = existing.filter((s) => s.id !== id);
  await AsyncStorage.setItem(KEY, JSON.stringify(updated));
}

export async function clearAll(): Promise<void> {
  await AsyncStorage.removeItem(KEY);
}
