import React, { useState } from "react";
import { Text, View, Pressable, Alert, Share } from "react-native";
import { router } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import {
  Screen,
  Heading,
  Button,
  Notice,
  Field,
  Card,
  Check,
  s,
  C,
} from "../components/ui";
import { useApp } from "../state/AppProvider";
import { validateAccount } from "../domain/model";
const terms = [
  {
    title: "이용약관",
    body: "회원가입·로그인에 실제 서버 계정을 사용합니다. 약관은 정식 서비스 운영 전 검토가 필요합니다.",
  },
  {
    title: "개인정보 처리 안내",
    body: "상담·사건 화면 기록은 현재 앱 실행 중 메모리에서만 유지되고 종료하거나 계정 전환 시 소실됩니다. 회원 계정은 서버 DB에 저장됩니다. 상담 내용은 AI API로 전송될 수 있으니 민감한 정보 입력에 주의해 주세요.",
  },
  {
    title: "법률정보 이용 안내",
    body: "자료 정리는 법률 전문가의 자문이나 확정적 판단이 아닙니다. AI 및 판례 검색 결과는 참고 정보이며 전문가의 법률 자문을 대체하지 않습니다.",
  },
];
export function Auth({ signup = false }: { signup?: boolean }) {
  const { register, login, busy } = useApp(),
    [name, setName] = useState(""),
    [email, setEmail] = useState(""),
    [password, setPassword] = useState(""),
    [repeat, setRepeat] = useState(""),
    [consents, setConsents] = useState([false, false, false]),
    [error, setError] = useState("");
  async function submit() {
    setError("");
    const mail = email.trim().toLowerCase();
    try {
      if (signup) {
        const msg = validateAccount(name, mail, password, repeat, consents);
        if (msg) { setError(msg); return; }
        await register(name.trim(), mail, password);
        Alert.alert("회원가입 완료", "가입했습니다. 로그인해 주세요.");
        router.replace("/login");
      } else {
        if (!mail || !password) { setError("이메일과 비밀번호를 입력해 주세요."); return; }
        await login(mail, password);
        router.replace("/(tabs)");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "요청에 실패했습니다.");
    }
  }
  return (
    <Screen>
      <View style={{ alignItems: "center", marginVertical: 18 }}>
        <View
          style={[
            s.iconbox,
            {
              width: 62,
              height: 62,
              borderRadius: 20,
              backgroundColor: C.green,
            },
          ]}
        >
          <Ionicons name="scale-outline" size={32} color={C.lime} />
        </View>
      </View>
      <Heading
        kicker="생활법률"
        title={signup ? "내 법률 기록의 시작" : "다시 만나 반가워요"}
        sub={
          signup
            ? "계정을 만들어 상담을 시작해 보세요."
            : "내 상황에 맞는 법률 길잡이"
        }
      />
      <Notice>
        회원 계정은 서버에 등록됩니다. 비회원 상담 기록은 앱을 종료하거나 회원으로 전환하면 사라집니다.
      </Notice>
      {signup ? (
        <Field
          label="이름"
          value={name}
          onChangeText={setName}
          maxLength={30}
        />
      ) : null}
      <Field
        label="이메일"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        keyboardType="email-address"
        autoCorrect={false}
      />
      <Field
        label="비밀번호"
        value={password}
        onChangeText={setPassword}
        secureTextEntry
        autoCapitalize="none"
        placeholder="8자 이상"
        maxLength={128}
      />
      {signup ? (
        <>
          <Field
            label="비밀번호 확인"
            value={repeat}
            onChangeText={setRepeat}
            secureTextEntry
            maxLength={128}
          />
          {terms.map((t, i) => (
            <View key={t.title}>
              <Check
                label={`${i === 2 ? "법률 자문이 아님 확인" : t.title + " 동의"} (필수)`}
                value={consents[i]}
                onChange={() =>
                  setConsents((a) => a.map((v, j) => (i === j ? !v : v)))
                }
              />
              <Pressable onPress={() => Alert.alert(t.title, t.body)}>
                <Text style={[s.link, { textAlign: "right", paddingTop: 0 }]}>
                  내용 보기
                </Text>
              </Pressable>
            </View>
          ))}
        </>
      ) : null}
      {error ? (
        <Text accessibilityRole="alert" style={s.error}>
          {error}
        </Text>
      ) : null}
      <Button
        label={signup ? "가입하기" : "로그인"}
        onPress={() => { void submit(); }}
        disabled={busy || (signup
            ? !name.trim() ||
              !email ||
              !password ||
              !repeat ||
              !consents.every(Boolean)
            : !email || !password)}
      />
      <View style={[s.row, { marginVertical: 12 }]}>
        <Pressable
          onPress={() => router.replace(signup ? "/login" : "/signup")}
        >
          <Text style={s.link}>
            {signup ? "이미 계정이 있나요? 로그인" : "회원가입"}
          </Text>
        </Pressable>
        <Pressable
          onPress={() =>
            Alert.alert(
              "비밀번호 찾기",
              "비밀번호 재설정은 아직 지원하지 않습니다.",
            )
          }
        >
          <Text style={s.link}>비밀번호 찾기</Text>
        </Pressable>
      </View>
      {!signup ? (
        <View style={{ gap: 12 }}>
          <Button
            secondary
            label="카카오로 시작"
            onPress={() =>
              Alert.alert(
                "준비 중",
                "카카오 인증 서버는 아직 연결되지 않았습니다.",
              )
            }
          />
          <Button
            secondary
            label="Google로 시작"
            onPress={() =>
              Alert.alert(
                "준비 중",
                "Google 인증 서버는 아직 연결되지 않았습니다.",
              )
            }
          />
        </View>
      ) : null}
      <Pressable onPress={() => router.replace("/(tabs)")}>
        <Text style={[s.link, { textAlign: "center", marginTop: 16 }]}>
          로그인 없이 체험하기 →
        </Text>
      </Pressable>
    </Screen>
  );
}
export function Profile() {
  const { data, update, clear, logout, busy } = useApp(),
    [editing, setEditing] = useState(false),
    [name, setName] = useState(data.profile?.name || "");
  return (
    <Screen>
      <Heading title="마이페이지" sub="현재 로그인 상태와 세션 기록을 관리해요." />
      <Card>
        <View style={s.row}>
          <View
            style={[s.iconbox, { width: 52, height: 52, borderRadius: 26 }]}
          >
            <Ionicons name="person-outline" size={24} color={C.green} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={s.h2}>{data.profile?.name || "방문자"}님</Text>
            <Text style={s.small}>
              {data.profile?.email || "로그인 없이 체험 중"}
            </Text>
          </View>
        </View>
        {data.profile ? (
          <Button
            secondary
            label="이름 수정"
            onPress={() => Alert.alert("준비 중", "서버 프로필 수정은 다음 단계에서 제공됩니다.")}
          />
        ) : (
          <Button
            label="로그인 / 회원가입"
            onPress={() => router.push("/login")}
          />
        )}
        {editing ? (
          <>
            <Field
              label="이름"
              value={name}
              onChangeText={setName}
              maxLength={30}
            />
            <Button
              label="수정 저장"
              disabled={!name.trim()}
              onPress={() => {
                update((d) => ({
                  ...d,
                  profile: d.profile
                    ? { ...d.profile, name: name.trim() }
                    : null,
                }));
                setEditing(false);
              }}
            />
          </>
        ) : null}
      </Card>
      <Notice>
        현재 세션의 사건 {data.cases.length}개 · 비회원 및 회원 사건의 영구 저장은 아직 연결 전입니다. 앱을 종료하면 사라집니다.
      </Notice>
      <Card>
        <Pressable
          style={s.row}
          onPress={() => {
            void Share.share({
              title: "생활법률 기록",
              message: JSON.stringify(
                {
                  version: 1,
                  exportedAt: new Date().toISOString(),
                  cases: data.cases,
                },
                null,
                2,
              ),
            }).catch(() => Alert.alert("공유 실패", "다시 시도해 주세요."));
          }}
        >
          <Text style={s.body}>사건 기록 내보내기 (JSON 텍스트)</Text>
          <Ionicons name="share-outline" size={20} color={C.green} />
        </Pressable>
        <View style={s.divider} />
        <Pressable
          onPress={() =>
            Alert.alert(
              "알림 설정",
              "기한은 사건 상세에 표시됩니다. 푸시·이메일 알림은 서버 연결 후 제공됩니다.",
            )
          }
        >
          <Text style={s.body}>알림 설정</Text>
        </Pressable>
        {terms.map((t) => (
          <View key={t.title}>
            <View style={s.divider} />
            <Pressable onPress={() => Alert.alert(t.title, t.body)}>
              <Text style={s.body}>{t.title} →</Text>
            </Pressable>
          </View>
        ))}
      </Card>
      <Text style={[s.small, { marginBottom: 22, textAlign: "center" }]}>
        생활법률 MOBILE · 22S · v1.0
      </Text>
      {data.profile ? (
        <Button
          secondary
          label={busy ? "로그아웃 중" : "로그아웃"}
          onPress={() => {
            void logout().then((warning) => {
              router.replace("/(tabs)");
              Alert.alert("로그아웃", warning || "로그아웃했습니다. 이전 계정의 화면 기록은 모두 초기화했습니다.");
            });
          }}
        />
      ) : null}
      <Pressable
        onPress={() =>
          Alert.alert(
            "모든 체험 데이터를 삭제할까요?",
            "현재 실행 중인 임시 기록을 초기화합니다. 회원 계정과 서버 데이터는 삭제하지 않습니다.",
            [
              { text: "취소", style: "cancel" },
              {
                text: "모두 삭제",
                style: "destructive",
                onPress: () => {
                  void clear()
                    .then(() => router.replace("/(tabs)"))
                    .catch(() =>
                      Alert.alert(
                        "삭제 실패",
                        "데이터를 삭제하지 못했습니다. 다시 시도해 주세요.",
                      ),
                    );
                },
              },
            ],
          )
        }
      >
        <Text
          style={[
            s.link,
            { color: C.danger, textAlign: "center", marginTop: 18 },
          ]}
        >
          현재 세션 기록 초기화
        </Text>
      </Pressable>
    </Screen>
  );
}
