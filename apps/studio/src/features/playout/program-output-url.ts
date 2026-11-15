import { programOutputLinkSchema } from "@webcg/contracts";

export function programOutputUrl(base: string, origin: string, value: unknown) {
  const link = programOutputLinkSchema.parse(value);
  const url = new URL(base, origin);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.hash ||
    url.search
  )
    throw Error("출력 창 주소 설정을 확인하세요.");
  url.searchParams.set("output", "program");
  url.searchParams.set("projectId", link.projectId);
  url.searchParams.set("profile", link.profile);
  url.hash = new URLSearchParams({ key: link.key }).toString();
  return url.href;
}
