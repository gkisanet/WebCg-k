import { svgDataUrl } from "@webcg/contracts";
import { useId } from "react";
import type { GraphicElement } from "./graphic-document";
import { cropViewBox } from "./graphic-image";
import { useGraphicImageSize } from "./useGraphicImageSize";

export function GraphicImageArtwork({
  node,
  clip,
}: {
  node: GraphicElement;
  clip: string;
}) {
  const id = `${useId().replaceAll(":", "")}-image-color`;
  const prepared = useGraphicImageSize(node.vector ? "" : node.source);
  const image = node.vector
    ? {
        source: svgDataUrl(node.vector.svg),
        status: "ready",
        size: { width: node.vector.width, height: node.vector.height },
      }
    : prepared;
  const adjust = node.imageAdjust;
  const changed = adjust && Object.values(adjust).some((value) => value !== 0);
  const imageElement = (
    <image
      href={image.source || undefined}
      width={node.imageCrop && image.size ? image.size.width : node.width}
      height={node.imageCrop && image.size ? image.size.height : node.height}
      preserveAspectRatio={`xMidYMid ${node.imageCrop ? "meet" : node.fit === "cover" ? "slice" : "meet"}`}
    />
  );
  return (
    <g
      clipPath={`url(#${clip})`}
      data-image-status={image.status}
      data-image-cropped={!!node.imageCrop}
    >
      {changed && (
        <defs>
          <filter
            id={id}
            x="0"
            y="0"
            width="100%"
            height="100%"
            colorInterpolationFilters="sRGB"
          >
            <feComponentTransfer>
              <feFuncR type="linear" slope={1 + adjust.brightness / 100} />
              <feFuncG type="linear" slope={1 + adjust.brightness / 100} />
              <feFuncB type="linear" slope={1 + adjust.brightness / 100} />
            </feComponentTransfer>
            <feComponentTransfer>
              <feFuncR
                type="linear"
                slope={1 + adjust.contrast / 100}
                intercept={-adjust.contrast / 200}
              />
              <feFuncG
                type="linear"
                slope={1 + adjust.contrast / 100}
                intercept={-adjust.contrast / 200}
              />
              <feFuncB
                type="linear"
                slope={1 + adjust.contrast / 100}
                intercept={-adjust.contrast / 200}
              />
            </feComponentTransfer>
            <feColorMatrix
              type="saturate"
              values={String(1 + adjust.saturation / 100)}
            />
          </filter>
        </defs>
      )}
      <g filter={changed ? `url(#${id})` : undefined}>
        {node.imageCrop
          ? image.size && (
              <svg
                aria-hidden="true"
                width={node.width}
                height={node.height}
                viewBox={cropViewBox(node.imageCrop, image.size)}
                preserveAspectRatio={`xMidYMid ${node.fit === "cover" ? "slice" : "meet"}`}
                overflow="hidden"
                data-image-crop-view=""
              >
                {imageElement}
              </svg>
            )
          : imageElement}
      </g>
    </g>
  );
}
