import { useMemo, useSyncExternalStore } from "react";
import { formatLocale } from "../../i18n";
import type { Item } from "../../model";
import { useMock } from "../../state";
import { type ImageAssetData, imageResolutionLabel } from "./image-quality";

export type ImageItem = Item & { imageAsset: ImageAssetData };
const books = new Map<string, ImageItem[]>();
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
function snapshot(workspace: string) {
  if (!books.has(workspace))
    books.set(
      workspace,
      workspace === "empty"
        ? []
        : [
            {
              file: "media-uhd.png",
              title: "UHD 방송 배경 · 예시",
              width: 3840,
              height: 2160,
              bytes: 36141,
            },
            {
              file: "media-hd.png",
              title: "HD 방송 배경 · 예시",
              width: 1920,
              height: 1080,
              bytes: 9988,
            },
            {
              file: "guide-photo-1280.png",
              title: "자료 이미지 1280 · 예시",
              width: 1280,
              height: 720,
              bytes: 4875,
            },
            {
              file: "guide-photo-640.png",
              title: "작은 이미지 640 · 예시",
              width: 640,
              height: 360,
              bytes: 1588,
            },
          ].map((entry, index) => ({
            id: `images-${index}`,
            title: entry.title,
            program: "미지정",
            status: imageResolutionLabel(entry),
            owner: "이지안",
            date: "어제 18:20",
            detail: "",
            variant: 3,
            imageAsset: {
              source: `/image-examples/${entry.file}`,
              fileName: entry.file,
              mime: "image/png",
              bytes: entry.bytes,
              width: entry.width,
              height: entry.height,
              ownerId: "designer",
              scope: "workspace",
              description: "해상도 확인용 예시 이미지입니다.",
              example: true,
            },
          })),
    );
  return books.get(workspace) as ImageItem[];
}

export function useImageAssets() {
  const { person, workspace } = useMock();
  const all = useSyncExternalStore(subscribe, () => snapshot(workspace.id));
  const items = useMemo(
    () =>
      all.filter(
        (item) =>
          item.imageAsset.scope === "workspace" ||
          item.imageAsset.ownerId === person.id,
      ),
    [all, person.id],
  );
  const canUpload = person.roles.some((role) =>
    ["production", "design", "admin"].includes(role),
  );
  const commit = (next: ImageItem[]) => {
    books.set(workspace.id, next);
    for (const listener of listeners) listener();
  };
  return {
    items,
    canUpload,
    add: (title: string, program: string, image: ImageAssetData) => {
      if (!canUpload) return null;
      const item: ImageItem = {
        id: crypto.randomUUID(),
        title,
        program,
        status: imageResolutionLabel(image),
        owner: person.name,
        date: `오늘 ${new Date().toLocaleTimeString(formatLocale(), { hour: "2-digit", minute: "2-digit", hour12: false })}`,
        detail: "",
        variant: 3,
        imageAsset: { ...image, ownerId: person.id },
      };
      commit([item, ...snapshot(workspace.id)]);
      return item;
    },
    update: (
      id: string,
      patch: Partial<Pick<ImageAssetData, "scope" | "description">>,
      details?: Pick<Item, "title" | "program">,
    ) => {
      if (!canUpload || !items.some((item) => item.id === id)) return;
      commit(
        snapshot(workspace.id).map((item) =>
          item.id === id
            ? {
                ...item,
                ...details,
                imageAsset: { ...item.imageAsset, ...patch },
              }
            : item,
        ),
      );
    },
  };
}

export { IMAGE_ACCEPT, readImageFile } from "./image-file";
