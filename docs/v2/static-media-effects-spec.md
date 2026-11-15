# Scene 이미지 데이터 예제

이 예제는 이전 schema 3 입력을 현재 Scene 계약으로 정규화하는 호환 검증에 사용합니다.
정확한 현재 타입은 `packages/contracts/src`를 참고하세요.

```json
{
  "runtimeVersion": "scene/0.7.0",
  "timeMs": 0,
  "output": { "width": 1920, "height": 1080, "imageQuality": "strict" },
  "data": {
    "revision": 1,
    "values": { "photo": { "type": "family", "family": { "id": "pattern-family", "revision": 1 } } }
  },
  "document": {
    "schemaVersion": 3, "id": "media-example", "revision": 1,
    "width": 1920, "height": 1080, "background": "#00000000",
    "fonts": [],
    "assets": [{ "id": "pattern-file", "revision": 1, "url": "/pattern-1.png" }],
    "fields": [{ "id": "photo", "label": "사진", "type": "image", "required": true }],
    "assetFamilies": [{
      "id": "pattern-family", "revision": 1, "compositionId": "pattern-1",
      "canonicalWidth": 600, "canonicalHeight": 300,
      "variants": [{
        "id": "original", "asset": { "id": "pattern-file", "revision": 1 },
        "pixelWidth": 600, "pixelHeight": 300,
        "sha256": "b0eb5bb92ddd2c2e3fdf47c1c8e0016e035e7b8d81c0ed186259a7088748788f",
        "compositionId": "pattern-1", "orientation": "normalized"
      }]
    }],
    "elements": [{
      "type": "image", "id": "photo-node", "x": 100, "y": 100,
      "width": 300, "height": 150, "rotationDeg": 0,
      "origin": { "x": 0.5, "y": 0.5 }, "clip": null,
      "fieldId": "photo", "source": { "type": "family", "family": { "id": "pattern-family", "revision": 1 } },
      "fit": "contain", "crop": { "x": 0.25, "y": 0.25, "width": 0.5, "height": 0.5 },
      "opacity": 0.8, "blendMode": "normal",
      "mask": { "type": "rect", "x": 0, "y": 0, "width": 300, "height": 150, "feather": 10 },
      "effects": [{ "id": "shadow-1", "type": "dropShadow", "enabled": true,
        "offsetX": 0, "offsetY": 8, "sigma": 4, "color": "#00000080" }]
    }]
  }
}
```
