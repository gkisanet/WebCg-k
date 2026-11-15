import { z } from "zod";

/** Column-vector affine matrix: x'=a*x+c*y+e, y'=b*x+d*y+f. */
export const affineTransformSchema = z
  .tuple([
    z.number().finite().min(-1_000_000).max(1_000_000),
    z.number().finite().min(-1_000_000).max(1_000_000),
    z.number().finite().min(-1_000_000).max(1_000_000),
    z.number().finite().min(-1_000_000).max(1_000_000),
    z.number().finite().min(-1_000_000).max(1_000_000),
    z.number().finite().min(-1_000_000).max(1_000_000),
  ])
  .refine((m) => {
    const determinant = m[0] * m[3] - m[1] * m[2];
    return (
      determinant !== 0 &&
      Number.isFinite(determinant) &&
      [
        m[3] / determinant,
        m[1] / determinant,
        m[2] / determinant,
        m[0] / determinant,
        (m[2] * m[5] - m[3] * m[4]) / determinant,
        (m[1] * m[4] - m[0] * m[5]) / determinant,
      ].every(Number.isFinite)
    );
  }, "역변환할 수 있는 유한 변환 행렬이어야 합니다.");
export type AffineTransform = z.infer<typeof affineTransformSchema>;
export const affineIdentity: AffineTransform = [1, 0, 0, 1, 0, 0];
export function multiplyAffine(
  a: AffineTransform,
  b: AffineTransform,
): AffineTransform {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}
