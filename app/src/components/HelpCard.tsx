import React from "react";
import { Alert, Linking, Text, View } from "react-native";
import { Button, Card, C, s } from "./ui";
import type { Category, LawyerGuide } from "../domain/model";
import { callAgency, helpView } from "../domain/lawyer";
import { openWebSource } from "../services/officialSource";

// Linking.openURL 은 안에서 this 를 쓰므로 떼어 넘기지 않고 감싸서 넘긴다.
const openUrl = (url: string) => Linking.openURL(url);
const openSite = (url: string) => openWebSource(url, Alert.alert, openUrl);

/** 상담 결과 05 · 도움받을 곳. 상담 분야의 기관과 공통 기관을 보여 주고, AI 값(lawyer)이 있으면 질문·자료를 덧붙인다. */
export function HelpCard({ category, lawyer }: { category: Category | ""; lawyer?: LawyerGuide }) {
  const view = helpView(category, lawyer);
  const hasAi = view.questions.length > 0 || view.documents.length > 0;

  return (
    <Card>
      <Text style={s.badge}>05 · 도움받을 곳</Text>
      <Text accessibilityRole="header" style={s.h2}>
        이런 곳에서 도움받을 수 있어요
      </Text>
      <View style={{ gap: 16 }}>
        {view.agencies.map((a) => (
          <View key={a.name} style={{ gap: 8 }}>
            <View style={{ gap: 2 }}>
              <Text style={s.label}>{a.name}</Text>
              <Text style={[s.body, { color: C.text }]}>{a.desc}</Text>
            </View>
            <View style={[s.grid, { gap: 8 }]}>
              <View style={{ flexGrow: 1, maxWidth: "100%" }}>
                <Button
                  secondary
                  label={`전화 ${a.phone}`}
                  accessibilityLabel={`${a.name} 전화 ${a.phone}`}
                  onPress={() => callAgency(a.phone, Alert.alert, openUrl)}
                />
              </View>
              <View style={{ flexGrow: 1, maxWidth: "100%" }}>
                <Button
                  secondary
                  label="홈페이지"
                  accessibilityLabel={`${a.name} 홈페이지 열기`}
                  onPress={() => openSite(a.url)}
                />
              </View>
            </View>
          </View>
        ))}
      </View>
      {hasAi ? <View style={[s.divider, { marginVertical: 4 }]} /> : null}
      {view.questions.length ? (
        <AiList title="상담할 때 물어볼 질문" items={view.questions} numbered />
      ) : null}
      {view.documents.length ? (
        <AiList title="챙겨 갈 자료" items={view.documents} spaced={view.questions.length > 0} />
      ) : null}
    </Card>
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
