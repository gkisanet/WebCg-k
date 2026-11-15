import { useEffect, useState } from "react";
import type { Item, PageDef } from "../../model";
import { useMock } from "../../state";
import { useImageAssets } from "../assets/image-assets";

export type ShareScope = "private" | "none" | "workspace" | "all";
export type ResourceInfo = {
  description: string;
  scope: ShareScope;
  seen: boolean;
};
export const shareLabels: Record<ShareScope, string> = {
  private: "나만 보기",
  none: "공유 안 함",
  workspace: "워크스페이스 공유",
  all: "전체 공유",
};
const sessions = new Map<string, Record<string, ResourceInfo>>();
export const isFileResource = (page: PageDef) =>
  page.id === "images" || page.id === "fonts";

export function resourceThreads(page: PageDef, item: Item) {
  if (item.variant === 3) return [];
  return [
    {
      id: `${item.id}-notice`,
      kind: "공지",
      title: `${item.title} · 사용 안내`,
      body: `${item.program}에서 사용할 ${page.title} 자료입니다. 방송에 사용하기 전 미리보기와 설명을 확인해 주세요.`,
      author: "이지안",
      time: "오늘 14:20",
    },
    ...(item.variant === 0
      ? [
          {
            id: `${item.id}-question`,
            kind: "문의·답변",
            title: "방송 적용 전 확인 요청",
            body: "이번 방송에 사용할 내용을 확인해 주세요. 변경 사항은 이 자료에 연결된 대화에서 함께 확인합니다.",
            author: "박서윤",
            time: "오늘 14:32",
          },
        ]
      : []),
  ];
}

function initialInfo(page: PageDef, item: Item): ResourceInfo {
  return {
    description:
      item.variant === 3
        ? ""
        : page.id === "images"
          ? "방송 배경과 자료 화면에 사용하는 이미지입니다. 화면 비율에 맞춰 잘리는 영역을 확인해 주세요."
          : page.id === "fonts"
            ? "한글 자막과 프로그램 타이틀에 사용하는 서체입니다. 글자 크기와 줄바꿈을 함께 확인해 주세요."
            : `${item.program} 방송에 사용하는 그래픽입니다. PD·기자가 준비한 문구를 적용하고 긴 제목의 줄바꿈을 확인합니다.`,
    scope: isFileResource(page) && item.variant === 0 ? "private" : "workspace",
    seen: false,
  };
}

// Isolated mock state, retained across page navigation within this app session.
export function useResourceInfo(page: PageDef) {
  const images = useImageAssets();
  const { person, workspace } = useMock();
  const key = `${person.id}:${workspace.id}:${page.id}`;
  const [values, setValues] = useState(() => sessions.get(key) ?? {});
  useEffect(() => {
    sessions.set(key, values);
  }, [key, values]);
  const get = (item: Item) =>
    item.imageAsset
      ? {
          ...initialInfo(page, item),
          ...values[item.id],
          scope: item.imageAsset.scope,
          description: item.imageAsset.description,
        }
      : (values[item.id] ?? initialInfo(page, item));
  const update = (item: Item, patch: Partial<ResourceInfo>) => {
    if (
      item.imageAsset &&
      (patch.scope !== undefined || patch.description !== undefined)
    )
      images.update(item.id, {
        ...(patch.description !== undefined
          ? { description: patch.description }
          : {}),
        ...(patch.scope === "private" || patch.scope === "workspace"
          ? { scope: patch.scope }
          : {}),
      });
    setValues((current) => ({
      ...current,
      [item.id]: { ...(current[item.id] ?? initialInfo(page, item)), ...patch },
    }));
  };
  return { get, update };
}
