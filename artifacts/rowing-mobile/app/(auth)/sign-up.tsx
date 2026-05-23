import { Feather } from "@expo/vector-icons";
import { useAuth, useSignUp, useSSO } from "@clerk/expo";
import * as AuthSession from "expo-auth-session";
import * as WebBrowser from "expo-web-browser";
import { Link, useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  useColorScheme,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

function useWarmUpBrowser() {
  useEffect(() => {
    if (Platform.OS !== "android") return;
    void WebBrowser.warmUpAsync();
    return () => {
      void WebBrowser.coolDownAsync();
    };
  }, []);
}

const PRIMARY = "#0697e0";
const DANGER = "#e83535";

export default function SignUpScreen() {
  useWarmUpBrowser();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const scheme = useColorScheme();
  const isDark = scheme === "dark";

  const bg = isDark ? "#0f172a" : "#f5f7fa";
  const card = isDark ? "#1e293b" : "#ffffff";
  const fg = isDark ? "#f1f5f9" : "#0f172a";
  const muted = isDark ? "#94a3b8" : "#64748b";
  const border = isDark ? "#334155" : "#e2e8f0";
  const inputBg = isDark ? "#0f172a" : "#f8fafc";

  const { signUp, errors, fetchStatus } = useSignUp();
  const { isSignedIn } = useAuth();
  const { startSSOFlow } = useSSO();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [verifyCode, setVerifyCode] = useState("");
  const [googleLoading, setGoogleLoading] = useState(false);

  const isLoading = fetchStatus === "fetching";
  const canSubmit = email.trim() !== "" && password.length >= 8 && !isLoading;

  const finalize = useCallback(
    async (signUp: any) => {
      await signUp.finalize({
        navigate: ({ session, decorateUrl }: any) => {
          if (session?.currentTask) return;
          router.replace("/(tabs)");
        },
      });
    },
    [router]
  );

  const handleSubmit = async () => {
    const { error } = await signUp.password({ emailAddress: email, password });
    if (error) return;
    await signUp.verifications.sendEmailCode();
  };

  const handleVerify = async () => {
    await signUp.verifications.verifyEmailCode({ code: verifyCode });
    if (signUp.status === "complete") await finalize(signUp);
  };

  const handleGoogle = useCallback(async () => {
    try {
      setGoogleLoading(true);
      const { createdSessionId, setActive } = await startSSOFlow({
        strategy: "oauth_google",
        redirectUrl: AuthSession.makeRedirectUri(),
      });
      if (createdSessionId) {
        await setActive!({
          session: createdSessionId,
          navigate: async ({ session, decorateUrl }: any) => {
            if (session?.currentTask) return;
            router.replace("/(tabs)");
          },
        });
      }
    } catch (err) {
      console.error(err);
    } finally {
      setGoogleLoading(false);
    }
  }, [startSSOFlow, router]);

  if (signUp.status === "complete" || isSignedIn) return null;

  // Email verification step
  if (
    signUp.status === "missing_requirements" &&
    signUp.unverifiedFields.includes("email_address") &&
    signUp.missingFields.length === 0
  ) {
    return (
      <View style={[styles.container, { backgroundColor: bg, paddingTop: insets.top + 20 }]}>
        <View style={[styles.card, { backgroundColor: card, borderColor: border }]}>
          <View style={styles.iconRow}>
            <View style={[styles.iconWrap, { backgroundColor: PRIMARY + "18" }]}>
              <Feather name="mail" size={22} color={PRIMARY} />
            </View>
          </View>
          <Text style={[styles.title, { color: fg }]}>Check your email</Text>
          <Text style={[styles.subtitle, { color: muted }]}>
            We sent a 6-digit code to{"\n"}
            <Text style={{ color: fg, fontFamily: "Inter_600SemiBold" }}>{email}</Text>
          </Text>

          <TextInput
            style={[styles.input, { backgroundColor: inputBg, borderColor: border, color: fg }]}
            placeholder="000000"
            placeholderTextColor={muted}
            value={verifyCode}
            onChangeText={setVerifyCode}
            keyboardType="numeric"
            maxLength={6}
            textAlign="center"
            style={[
              styles.input,
              styles.codeInput,
              { backgroundColor: inputBg, borderColor: border, color: fg },
            ]}
            autoFocus
          />
          {errors.fields.code && (
            <Text style={styles.fieldError}>{errors.fields.code.message}</Text>
          )}

          <TouchableOpacity
            style={[styles.btn, { backgroundColor: PRIMARY, opacity: isLoading ? 0.7 : 1 }]}
            onPress={handleVerify}
            disabled={isLoading || verifyCode.length < 6}
            activeOpacity={0.85}
          >
            {isLoading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.btnText}>Verify email</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => signUp.verifications.sendEmailCode()}
            style={{ alignItems: "center", marginTop: 8 }}
          >
            <Text style={[styles.link, { color: PRIMARY }]}>Resend code</Text>
          </TouchableOpacity>
        </View>
        {/* Required for bot protection */}
        <View nativeID="clerk-captcha" />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: bg }}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        contentContainerStyle={[
          styles.scrollContent,
          { paddingTop: insets.top + 20, paddingBottom: insets.bottom + 40 },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        {/* Logo / brand */}
        <View style={styles.brandRow}>
          <View style={[styles.brandIcon, { backgroundColor: PRIMARY }]}>
            <Feather name="activity" size={26} color="#fff" />
          </View>
          <Text style={[styles.brandName, { color: fg }]}>House Cat Rowing</Text>
        </View>

        <View style={[styles.card, { backgroundColor: card, borderColor: border }]}>
          <Text style={[styles.title, { color: fg }]}>Create account</Text>
          <Text style={[styles.subtitle, { color: muted }]}>
            Track your rowing performance
          </Text>

          {/* Google SSO */}
          <TouchableOpacity
            style={[styles.googleBtn, { borderColor: border, backgroundColor: card }]}
            onPress={handleGoogle}
            disabled={googleLoading}
            activeOpacity={0.8}
          >
            {googleLoading ? (
              <ActivityIndicator color={muted} size="small" />
            ) : (
              <>
                <Text style={{ fontSize: 16, marginRight: 10 }}>G</Text>
                <Text style={[styles.googleBtnText, { color: fg }]}>Continue with Google</Text>
              </>
            )}
          </TouchableOpacity>

          <View style={styles.dividerRow}>
            <View style={[styles.divider, { backgroundColor: border }]} />
            <Text style={[styles.dividerText, { color: muted }]}>or</Text>
            <View style={[styles.divider, { backgroundColor: border }]} />
          </View>

          {/* Email */}
          <Text style={[styles.label, { color: fg }]}>Email</Text>
          <TextInput
            style={[styles.input, { backgroundColor: inputBg, borderColor: border, color: fg }]}
            placeholder="you@example.com"
            placeholderTextColor={muted}
            value={email}
            onChangeText={setEmail}
            autoCapitalize="none"
            keyboardType="email-address"
            textContentType="emailAddress"
            autoComplete="email"
          />
          {errors.fields.emailAddress && (
            <Text style={styles.fieldError}>{errors.fields.emailAddress.message}</Text>
          )}

          {/* Password */}
          <Text style={[styles.label, { color: fg }]}>Password</Text>
          <View style={[styles.passwordWrap, { backgroundColor: inputBg, borderColor: border }]}>
            <TextInput
              style={[styles.passwordInput, { color: fg }]}
              placeholder="Min. 8 characters"
              placeholderTextColor={muted}
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              textContentType="newPassword"
              autoComplete="new-password"
              returnKeyType="go"
              onSubmitEditing={canSubmit ? handleSubmit : undefined}
            />
            <Pressable onPress={() => setShowPassword((v) => !v)} style={styles.eyeBtn}>
              <Feather name={showPassword ? "eye-off" : "eye"} size={18} color={muted} />
            </Pressable>
          </View>
          {errors.fields.password && (
            <Text style={styles.fieldError}>{errors.fields.password.message}</Text>
          )}

          {/* General error */}
          {errors.global && (
            <View style={[styles.errorBox, { backgroundColor: DANGER + "18", borderColor: DANGER + "40" }]}>
              <Feather name="alert-circle" size={14} color={DANGER} />
              <Text style={[styles.errorText, { color: DANGER }]}>{errors.global.message}</Text>
            </View>
          )}

          <TouchableOpacity
            style={[styles.btn, { backgroundColor: PRIMARY, opacity: canSubmit ? 1 : 0.5 }]}
            onPress={handleSubmit}
            disabled={!canSubmit}
            activeOpacity={0.85}
          >
            {isLoading ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.btnText}>Create account</Text>
            )}
          </TouchableOpacity>

          <View style={styles.footerRow}>
            <Text style={[styles.footerText, { color: muted }]}>Already have an account? </Text>
            <Link href="/(auth)/sign-in" asChild>
              <TouchableOpacity>
                <Text style={[styles.link, { color: PRIMARY }]}>Sign in</Text>
              </TouchableOpacity>
            </Link>
          </View>
        </View>
        {/* Required for Clerk's bot sign-up protection */}
        <View nativeID="clerk-captcha" />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 20,
    alignItems: "center",
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: 20,
    alignItems: "center",
  },
  brandRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginBottom: 28,
  },
  brandIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  brandName: {
    fontSize: 20,
    fontFamily: "Inter_700Bold",
  },
  card: {
    width: "100%",
    maxWidth: 420,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    padding: 24,
    gap: 4,
  },
  iconRow: { alignItems: "center", marginBottom: 8 },
  iconWrap: {
    width: 52,
    height: 52,
    borderRadius: 14,
    alignItems: "center",
    justifyContent: "center",
  },
  title: {
    fontSize: 22,
    fontFamily: "Inter_700Bold",
    marginBottom: 2,
    textAlign: "center",
  },
  subtitle: {
    fontSize: 14,
    fontFamily: "Inter_400Regular",
    textAlign: "center",
    marginBottom: 16,
  },
  googleBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 4,
  },
  googleBtnText: {
    fontSize: 15,
    fontFamily: "Inter_500Medium",
  },
  dividerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginVertical: 12,
  },
  divider: { flex: 1, height: StyleSheet.hairlineWidth },
  dividerText: { fontSize: 13, fontFamily: "Inter_400Regular" },
  label: {
    fontSize: 13,
    fontFamily: "Inter_500Medium",
    marginBottom: 6,
    marginTop: 8,
  },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
    marginBottom: 2,
  },
  codeInput: {
    fontSize: 28,
    fontFamily: "Inter_700Bold",
    letterSpacing: 8,
    textAlign: "center",
    paddingVertical: 16,
  },
  passwordWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    marginBottom: 2,
  },
  passwordInput: {
    flex: 1,
    paddingVertical: 12,
    fontSize: 15,
    fontFamily: "Inter_400Regular",
  },
  eyeBtn: { padding: 4 },
  fieldError: {
    fontSize: 12,
    fontFamily: "Inter_400Regular",
    color: DANGER,
    marginBottom: 4,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
    borderRadius: 8,
    borderWidth: 1,
    marginVertical: 4,
  },
  errorText: { fontSize: 13, fontFamily: "Inter_400Regular", flex: 1 },
  btn: {
    paddingVertical: 14,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 16,
  },
  btnText: {
    color: "#fff",
    fontSize: 16,
    fontFamily: "Inter_600SemiBold",
  },
  footerRow: {
    flexDirection: "row",
    justifyContent: "center",
    marginTop: 16,
  },
  footerText: { fontSize: 14, fontFamily: "Inter_400Regular" },
  link: { fontSize: 14, fontFamily: "Inter_600SemiBold" },
});
