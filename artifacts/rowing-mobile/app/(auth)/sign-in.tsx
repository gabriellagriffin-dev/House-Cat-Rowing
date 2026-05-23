import { Feather } from "@expo/vector-icons";
import { useSignIn, useSSO } from "@clerk/expo";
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

// Preloads browser on Android for faster OAuth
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

export default function SignInScreen() {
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

  const { signIn, errors, fetchStatus } = useSignIn();
  const { startSSOFlow } = useSSO();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [verifyCode, setVerifyCode] = useState("");
  const [googleLoading, setGoogleLoading] = useState(false);

  const isLoading = fetchStatus === "fetching";
  const canSubmit = email.trim() !== "" && password !== "" && !isLoading;

  const finalize = useCallback(
    async (signIn: any) => {
      await signIn.finalize({
        navigate: ({ session, decorateUrl }: any) => {
          if (session?.currentTask) return;
          const url = decorateUrl("/");
          if (url.startsWith("http")) {
            // handled by Clerk
          } else {
            router.replace("/(tabs)");
          }
        },
      });
    },
    [router]
  );

  const handleSubmit = async () => {
    const { error } = await signIn.password({ emailAddress: email, password });
    if (error) return;
    if (signIn.status === "complete") await finalize(signIn);
    else if (signIn.status === "needs_client_trust") {
      const factor = signIn.supportedSecondFactors?.find(
        (f: any) => f.strategy === "email_code"
      );
      if (factor) await signIn.mfa.sendEmailCode();
    }
  };

  const handleVerify = async () => {
    await signIn.mfa.verifyEmailCode({ code: verifyCode });
    if (signIn.status === "complete") await finalize(signIn);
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

  // MFA / client-trust screen
  if (signIn.status === "needs_client_trust") {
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
            We sent a verification code to {email}
          </Text>

          <TextInput
            style={[styles.input, { backgroundColor: inputBg, borderColor: border, color: fg }]}
            placeholder="6-digit code"
            placeholderTextColor={muted}
            value={verifyCode}
            onChangeText={setVerifyCode}
            keyboardType="numeric"
            maxLength={6}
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
              <Text style={styles.btnText}>Verify</Text>
            )}
          </TouchableOpacity>

          <TouchableOpacity
            onPress={() => signIn.mfa.sendEmailCode()}
            style={{ alignItems: "center", marginTop: 8 }}
          >
            <Text style={[styles.link, { color: PRIMARY }]}>Resend code</Text>
          </TouchableOpacity>
          <TouchableOpacity
            onPress={() => signIn.reset()}
            style={{ alignItems: "center", marginTop: 4 }}
          >
            <Text style={[styles.link, { color: muted }]}>Start over</Text>
          </TouchableOpacity>
        </View>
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
          styles.container,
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
          <Text style={[styles.title, { color: fg }]}>Welcome back</Text>
          <Text style={[styles.subtitle, { color: muted }]}>Sign in to your account</Text>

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
                <GoogleIcon />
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
          {errors.fields.identifier && (
            <Text style={styles.fieldError}>{errors.fields.identifier.message}</Text>
          )}

          {/* Password */}
          <Text style={[styles.label, { color: fg }]}>Password</Text>
          <View style={[styles.passwordWrap, { backgroundColor: inputBg, borderColor: border }]}>
            <TextInput
              style={[styles.passwordInput, { color: fg }]}
              placeholder="••••••••"
              placeholderTextColor={muted}
              value={password}
              onChangeText={setPassword}
              secureTextEntry={!showPassword}
              textContentType="password"
              autoComplete="current-password"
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
              <Text style={styles.btnText}>Sign in</Text>
            )}
          </TouchableOpacity>

          <View style={styles.footerRow}>
            <Text style={[styles.footerText, { color: muted }]}>Don't have an account? </Text>
            <Link href="/(auth)/sign-up" asChild>
              <TouchableOpacity>
                <Text style={[styles.link, { color: PRIMARY }]}>Sign up</Text>
              </TouchableOpacity>
            </Link>
          </View>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function GoogleIcon() {
  return (
    <View style={{ width: 18, height: 18, marginRight: 10 }}>
      <Text style={{ fontSize: 16, lineHeight: 18 }}>G</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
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
    gap: 2,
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
