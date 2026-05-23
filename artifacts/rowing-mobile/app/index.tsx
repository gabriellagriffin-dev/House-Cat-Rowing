import { useAuth } from "@clerk/expo";
import { Redirect } from "expo-router";
import React from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";

/**
 * Root route. Expo Router doesn't auto-pick between two route GROUPS
 * (`(auth)` and `(tabs)`) when the user hits `/`, so without an index
 * route here the screen renders blank and the user can never reach
 * sign-in. We send signed-in users into the tabs and everyone else to
 * sign-in, after Clerk has finished loading from secure storage.
 */
export default function Index() {
  const { isSignedIn, isLoaded } = useAuth();

  if (!isLoaded) {
    return (
      <View style={styles.center}>
        <ActivityIndicator size="large" color="#0697e0" />
      </View>
    );
  }

  return isSignedIn
    ? <Redirect href="/(tabs)" />
    : <Redirect href="/(auth)/sign-in" />;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
});
