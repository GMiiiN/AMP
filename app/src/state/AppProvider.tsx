import React, { createContext, useContext, useEffect, useRef, useState, ReactNode } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { ActivityIndicator, View, Text } from "react-native";
import { AppData, initialData, Profile } from "../domain/model";
import { loginMember, logoutMember, registerMember } from "../services/auth";

// Legacy records must never be recovered into a new guest or account session.
const LEGACY_KEY = "@lifelaw/mobile/v1";
type Store = {
  data: AppData;
  update: (fn: (d: AppData) => AppData) => void;
  storageError: string;
  retry: () => void;
  account: null;
  setAccount: (account: null) => void;
  clear: () => Promise<void>;
  memberToken: string | null;
  busy: boolean;
  register: (name: string, email: string, password: string) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  logout: () => Promise<string | null>;
};
const Context = createContext<Store | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [data, setData] = useState<AppData>(initialData);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState("");
  const tokenRef = useRef<string | null>(null);
  const authLock = useRef(false);

  useEffect(() => {
    // One-time migration: discard prior guest/local data rather than silently using it.
    // Memory-only guest data is not persisted or restored thereafter.
    let active = true;
    AsyncStorage.removeItem(LEGACY_KEY)
      .catch(() => { if (active) setStorageError("이전 버전의 로컬 기록 삭제에 실패했습니다. 앱 저장소를 초기화해 주세요."); })
      .finally(() => { if (active) setReady(true); });
    return () => { active = false; };
  }, []);

  function reset(profile: Profile | null = null) {
    setData({ ...initialData(), profile });
  }

  async function register(name: string, email: string, password: string) {
    if (authLock.current) throw Error("다른 인증 요청을 처리 중입니다.");
    authLock.current = true;
    setBusy(true);
    try { await registerMember(name, email, password); }
    finally { setBusy(false); authLock.current = false; }
  }

  async function login(email: string, password: string) {
    if (authLock.current) throw Error("다른 인증 요청을 처리 중입니다.");
    authLock.current = true;
    setBusy(true);
    try {
      const result = await loginMember(email, password);
      // Successful transition destroys all guest/member in-memory records and draft data.
      tokenRef.current = result.token;
      setToken(result.token);
      reset(result.profile);
    } finally { setBusy(false); authLock.current = false; }
  }

  async function logout(): Promise<string | null> {
    if (authLock.current) return "다른 인증 요청을 처리 중입니다.";
    authLock.current = true;
    setBusy(true);
    const activeToken = tokenRef.current;
    // Immediately prevent previous member data from being shown, even if network fails.
    tokenRef.current = null;
    setToken(null);
    reset();
    try {
      if (activeToken) await logoutMember(activeToken);
      return null;
    } catch {
      return "기기에서는 로그아웃됐지만 서버 토큰 폐기를 확인하지 못했습니다. 잠시 후 토큰이 만료됩니다.";
    } finally { setBusy(false); authLock.current = false; }
  }

  async function clear() {
    // "Clear session records" must NOT silently log out a member or invalidate a valid token.
    // It clears only temporary draft/cases, retaining the authenticated profile.
    setData((previous) => ({ ...initialData(), profile: tokenRef.current ? previous.profile : null }));
    try { await AsyncStorage.removeItem(LEGACY_KEY); setStorageError(""); }
    catch { setStorageError("기존 로컬 기록 정리에 실패했습니다. 앱 저장소를 초기화해 주세요."); }
  }

  if (!ready) return (
    <View style={{ flex: 1, justifyContent: "center", alignItems: "center", backgroundColor: "#F6F7F2" }}>
      <ActivityIndicator color="#234A3C" />
      <Text>임시 상태를 준비하고 있어요</Text>
    </View>
  );
  return (
    <Context.Provider value={{
      data, update: setData, storageError, retry: () => {
        void AsyncStorage.removeItem(LEGACY_KEY)
          .then(() => setStorageError(""))
          .catch(() => setStorageError("기존 로컬 기록 삭제에 실패했습니다. 앱 저장소를 초기화해 주세요."));
      },
      account: null, setAccount: () => {}, clear,
      memberToken: token, busy, register, login, logout,
    }}>
      {children}
    </Context.Provider>
  );
}

export function useApp() {
  const value = useContext(Context);
  if (!value) throw Error("AppProvider missing");
  return value;
}
