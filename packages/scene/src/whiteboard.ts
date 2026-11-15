import type { InkStroke } from "@webcg/contracts";
export function paintBoard(canvas: HTMLCanvasElement, strokes: InkStroke[]) {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  for (const s of strokes) {
    ctx.save();
    ctx.globalCompositeOperation =
      s.tool === "eraser" ? "destination-out" : "source-over";
    ctx.globalAlpha = s.tool === "highlighter" ? 0.32 : 1;
    ctx.strokeStyle = s.color;
    ctx.fillStyle = s.color;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    // One composited mask per highlighter avoids darker overlap at sampled points.
    if (s.tool === "highlighter") {
      ctx.lineWidth = s.width;
      ctx.beginPath();
      s.points.forEach((p, i) => {
        if (i) ctx.lineTo(p.x, p.y);
        else ctx.moveTo(p.x, p.y);
      });
      ctx.stroke();
    } else {
      s.points.forEach((p, i) => {
        const previous = s.points[i - 1];
        ctx.lineWidth = s.width * (0.35 + p.pressure * 1.3);
        ctx.beginPath();
        if (previous) {
          ctx.moveTo(previous.x, previous.y);
          ctx.lineTo(p.x, p.y);
          ctx.stroke();
        } else {
          ctx.arc(p.x, p.y, ctx.lineWidth / 2, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    }
    if (s.tool === "highlighter" && s.points.length === 1) {
      const p = s.points[0];
      if (p) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, s.width / 2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }
}
