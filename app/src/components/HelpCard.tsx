import React, { useState } from "react";
import {
  Alert,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Button, Card, C, s } from "./ui";
import { useApp } from "../state/AppProvider";
import type { Category, LawyerGuide } from "../domain/model";
import {
  FIELDS,
  LAWYER_NOTICE,
  REGIONS,
  callAgency,
  fieldName,
  helpView,
  klawUrl,
  regionName,
} from "../domain/lawyer";
import { openWebSource } from "../services/officialSource";

/** s.badge 의 글자색. 흰 바탕 명암비 5.05:1 (C.muted 는 4.5:1 에 못 미쳐 이 카드에 쓰지 않는다) */
const SUB = "#5D764B";
/** 고르는 창 뒤의 어두운 색. C.text 를 45%로 옅게 한 색 */
const DIM = "rgba(38,60,50,0.45)";
// Linking.openURL 은 안에서 this 를 쓰므로 떼어 넘기지 않고 감싸서 넘긴다.
const openUrl = (url: string) => Linking.openURL(url);
const openSite = (url: string) => openWebSource(url, Alert.alert, openUrl);

type Sheet = "field" | "region" | "find";

/** 상담 결과 05 · 도움받을 곳. AI 값(lawyer)이 없으면 상담 분야의 기본 분야와 기관만 보여 준다. */
export function HelpCard({ category, lawyer }: { category: Category | ""; lawyer?: LawyerGuide }) {
  const { data, update } = useApp();
  const big = useWindowDimensions().fontScale >= 1.3;
  // 사용자가 바꾼 분야는 이 카드에만 둔다. 결과를 새로 받으면 카드가 다시 그려져 AI가 고른 분야로 돌아간다.
  const [picked, setPicked] = useState<string>();
  const [sheet, setSheet] = useState<Sheet>("field");
  const [open, setOpen] = useState(false);
  const view = helpView(category, lawyer, picked);
  const region = data.region;
  const hasAi = view.questions.length > 0 || view.documents.length > 0;

  function show(kind: Sheet) {
    setSheet(kind);
    setOpen(true);
  }
  function find() {
    if (!region) return show("find");
    openSite(klawUrl(region, view.field));
  }
  function choose(code: string) {
    setOpen(false);
    if (sheet === "field") return setPicked(code);
    update((a) => ({ ...a, region: code }));
    // 웹에서 팝업으로 막히지 않도록 누른 함수 안에서 바로 연다.
    if (sheet === "find") openSite(klawUrl(code, view.field));
  }

  return (
    <Card>
      <Text style={s.badge}>05 · 도움받을 곳</Text>
      <Text accessibilityRole="header" style={s.h2}>
        {view.field ? `${fieldName(view.field)} 분야 변호사를 찾아보세요` : "내 지역 변호사를 찾아보세요"}
      </Text>
      {view.reason ? (
        <Text style={[s.body, { color: C.text }]}>
          <Text style={{ fontWeight: "600" }}>AI가 고른 이유:</Text> {view.reason}
        </Text>
      ) : null}
      {view.field ? null : (
        <Text style={[s.body, { color: C.text }]}>분야를 고르면 목록을 좁힐 수 있어요.</Text>
      )}
      <View style={{ flexDirection: big ? "column" : "row", gap: 8 }}>
        <PickBox label="분야" value={fieldName(view.field) ?? ""} big={big} onPress={() => show("field")} />
        <PickBox
          label="지역"
          value={regionName(region) ?? "골라 주세요"}
          empty={!region}
          big={big}
          onPress={() => show("region")}
        />
      </View>
      <Button
        label="변호사 찾기"
        icon="open-outline"
        accessibilityLabel={region ? "변호사 찾기, 브라우저에서 열려요" : "변호사 찾기"}
        onPress={find}
      />
      <Text style={[s.small, { color: SUB }]}>{LAWYER_NOTICE}</Text>
      {hasAi ? <View style={[s.divider, { marginVertical: 4 }]} /> : null}
      {view.questions.length ? (
        <AiList title="변호사에게 물어볼 질문" items={view.questions} numbered />
      ) : null}
      {view.documents.length ? (
        <AiList title="챙겨 갈 자료" items={view.documents} spaced={view.questions.length > 0} />
      ) : null}
      <View style={[s.divider, { marginVertical: 4 }]} />
      <View style={{ gap: 16 }}>
        <Text accessibilityRole="header" style={s.label}>
          공식 상담 기관
        </Text>
        {view.agencies.map((a) => (
          <View key={a.name} style={{ gap: 8 }}>
            <Text style={[s.body, { color: C.text }]}>{a.name}</Text>
            <View style={[s.grid, { gap: 8 }]}>
              {a.phones.map(([label, number]) => (
                <View key={number} style={{ flexGrow: 1, maxWidth: "100%" }}>
                  <Button
                    secondary
                    label={label}
                    accessibilityLabel={label.startsWith("긴급") ? label : `${a.name} ${label}`}
                    onPress={() => callAgency(number, label, Alert.alert, openUrl)}
                  />
                </View>
              ))}
              <View style={{ flexGrow: 1, maxWidth: "100%" }}>
                <Button
                  secondary
                  label="사이트 열기"
                  accessibilityLabel={`${a.name} 사이트 열기`}
                  onPress={() => openSite(a.url)}
                />
              </View>
            </View>
          </View>
        ))}
      </View>
      <PickSheet
        open={open}
        kind={sheet}
        current={sheet === "field" ? view.field : region}
        aiField={view.aiField}
        big={big}
        onChoose={choose}
        onClose={() => setOpen(false)}
      />
    </Card>
  );
}

function PickBox({
  label,
  value,
  empty = false,
  big,
  onPress,
}: {
  label: string;
  value: string;
  empty?: boolean;
  big: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label} ${value}`}
      onPress={onPress}
      style={({ pressed }) => [
        s.option,
        { marginBottom: 0, paddingVertical: 9, paddingHorizontal: 14, gap: 8 },
        !big && { flex: 1 },
        pressed && { opacity: 0.75 },
      ]}
    >
      <View style={{ flex: 1 }}>
        <Text style={[s.small, { color: SUB }]}>{label}</Text>
        <Text style={[s.label, empty && { fontWeight: "400" }]}>{value}</Text>
      </View>
      <Ionicons name="chevron-down" size={18} color={C.green} />
    </Pressable>
  );
}

function AiList({
  title,
  items,
  numbered = false,
  spaced = false,
}: {
  title: string;
  items: string[];
  numbered?: boolean;
  spaced?: boolean;
}) {
  return (
    <View style={[{ gap: 6 }, spaced && { marginTop: 6 }]}>
      <View style={s.row}>
        <Text accessibilityRole="header" style={[s.label, { flex: 1 }]}>
          {title}
        </Text>
        <Text style={s.badge}>AI 작성</Text>
      </View>
      {items.map((item, i) => (
        <View
          key={`${i}-${item}`}
          accessible
          accessibilityLabel={numbered ? undefined : item}
          style={{ flexDirection: "row", gap: 8 }}
        >
          <Text style={[s.body, { color: C.green, fontWeight: "600", minWidth: 11 }]}>
            {numbered ? i + 1 : "•"}
          </Text>
          <Text style={[s.body, { color: C.text, flex: 1 }]}>{item}</Text>
        </View>
      ))}
    </View>
  );
}

/** 화면 아래에서 열리는 고르는 창. 지역은 한 줄에 4개, 분야는 3개. */
function PickSheet({
  open,
  kind,
  current,
  aiField,
  big,
  onChoose,
  onClose,
}: {
  open: boolean;
  kind: Sheet;
  current?: string;
  aiField?: string;
  big: boolean;
  onChoose: (code: string) => void;
  onClose: () => void;
}) {
  const insets = useSafeAreaInsets();
  const isRegion = kind !== "field";
  const title = kind === "find" ? "어느 지역에서 찾을까요?" : isRegion ? "지역 고르기" : "변호사 분야 고르기";
  const sub =
    kind === "find"
      ? "지역을 고르면 '나의 변호사' 검색 결과가 바로 열려요."
      : !isRegion && aiField
        ? `AI가 고른 분야: ${fieldName(aiField)}`
        : "";
  return (
    <Modal
      visible={open}
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <View style={{ flex: 1, justifyContent: "flex-end" }}>
        <Pressable
          accessible={false}
          aria-hidden
          tabIndex={-1}
          onPress={onClose}
          style={[StyleSheet.absoluteFill, { backgroundColor: DIM }]}
        />
        <View
          style={{
            backgroundColor: C.white,
            borderTopLeftRadius: 18,
            borderTopRightRadius: 18,
            maxHeight: "85%",
            width: "100%",
            maxWidth: 560,
            alignSelf: "center",
          }}
        >
          <ScrollView
            style={{ flexGrow: 0 }}
            contentContainerStyle={{ paddingTop: 14, paddingHorizontal: 22, paddingBottom: 22 + insets.bottom }}
          >
            <View style={s.row}>
              <Text accessibilityRole="header" style={[s.h2, { flex: 1 }]}>
                {title}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="닫기"
                onPress={onClose}
                style={{ width: 48, height: 48, alignItems: "center", justifyContent: "center", marginRight: -12 }}
              >
                <Ionicons name="close" size={24} color={C.green} />
              </Pressable>
            </View>
            {sub ? <Text style={[s.body, { color: C.text, marginBottom: 14 }]}>{sub}</Text> : null}
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel={isRegion ? "지역" : "변호사 분야"}
              style={[s.grid, { gap: 8 }]}
            >
              {(isRegion ? REGIONS : FIELDS).map(([code, name]) => {
                const on = code === current;
                return (
                  <Pressable
                    key={code || "all"}
                    accessibilityRole="radio"
                    aria-checked={on}
                    onPress={() => onChoose(code)}
                    style={[
                      s.chip,
                      {
                        flexGrow: 1,
                        flexBasis: big ? "45%" : isRegion ? "22%" : "30%",
                        minHeight: 48,
                        paddingHorizontal: 6,
                        alignItems: "center",
                        justifyContent: "center",
                      },
                      on && { backgroundColor: C.green },
                    ]}
                  >
                    <Text style={[{ fontSize: 13, color: C.green }, on && { color: C.white, fontWeight: "700" }]}>
                      {name}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            {isRegion ? null : (
              <Text style={[s.small, { color: SUB, marginTop: 14 }]}>
                목록에 없는 분야는 &apos;나의 변호사&apos; 화면에서 고를 수 있어요.
              </Text>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}
