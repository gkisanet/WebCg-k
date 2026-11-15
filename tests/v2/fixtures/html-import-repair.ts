// The reported response: JSON quotes and all HTML closing tags were lost.
export const peopleImport = {
  html: `<section class="graphic-root">
  <div class="bg-layer" aria-hidden="true">
    <div class="bg-accent-bar">

  <div class="content-layer">
    <article class="person-col">
      <header class="person-header">
        <span class="accent-bullet" aria-hidden="true">
        <h2 class="person-name" data-field="person1_name">
        <p class="person-role" data-field="person1_role">
      <div class="person-detail-box" data-step="detail">
        <div class="detail-divider" aria-hidden="true">
        <p class="person-detail" data-field="person1_detail">

    <article class="person-col">
      <header class="person-header">
        <span class="accent-bullet" aria-hidden="true">
        <h2 class="person-name" data-field="person2_name">
        <p class="person-role" data-field="person2_role">
      <div class="person-detail-box" data-step="detail">
        <div class="detail-divider" aria-hidden="true">
        <p class="person-detail" data-field="person2_detail">

    <article class="person-col">
      <header class="person-header">
        <span class="accent-bullet" aria-hidden="true">
        <h2 class="person-name" data-field="person3_name">
        <p class="person-role" data-field="person3_role">
      <div class="person-detail-box" data-step="detail">
        <div class="detail-divider" aria-hidden="true">
        <p class="person-detail" data-field="person3_detail">
`,
  css: `:host{display:block;width:100%;height:100%;overflow:hidden}
*{box-sizing:border-box;margin:0;padding:0}[hidden]{display:none!important}
.graphic-root{position:relative;width:100%;height:100%;container-type:size;font-family:'WebCG Preview',sans-serif;color:#fff;overflow:hidden}
.bg-layer{position:absolute;inset:0;background:#102b39}
.bg-accent-bar{position:absolute;inset:0 0 auto;height:2.2cqh;background:#82dfca}
.content-layer{position:relative;width:100%;height:100%;padding:6.5cqh 4%;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2.2cqw}
.person-col{min-width:0;overflow:hidden}
.person-header{display:flex;align-items:baseline;gap:.7cqw}
.accent-bullet{width:.42cqw;height:11.5cqh;background:#82dfca}
.person-name{font-size:13.5cqh;white-space:nowrap}
.person-role{font-size:9.5cqh;color:#82dfca;white-space:nowrap}
.person-detail-box{margin-top:3.6cqh}
.detail-divider{height:.6cqh;background:#82dfca40;margin-bottom:3.2cqh}
.person-detail{font-size:8.2cqh;line-height:1.35;white-space:pre-line}`,
  js: `export default graphic => {
  const render = ({step} = {}) => {
    for (const target of graphic.targets) {
      target.root.querySelectorAll('[data-step="detail"]').forEach(el => {
        el.hidden = step !== 'detail';
      });
    }
  };
  return {prepare:render,settle:render,show:render,update(){},goto:render,out(){},dispose(){}};
};`,
  fields: [1, 2, 3].flatMap((person) => [
    {
      id: `person${person}_name`,
      key: `person${person}_name`,
      label: `${person}번 이름`,
      type: "text",
    },
    {
      id: `person${person}_role`,
      key: `person${person}_role`,
      label: `${person}번 직함`,
      type: "text",
    },
    {
      id: `person${person}_detail`,
      key: `person${person}_detail`,
      label: `${person}번 상세 내용`,
      type: "multiline",
    },
  ]),
  defaults: {
    person1_name: "김민서",
    person1_role: "경제부 기자",
    person1_detail:
      "현 경제부 금융정책팀장\n전 뉴욕 특파원\n거시경제·금융시장 분석 전문",
    person2_name: "박준혁",
    person2_role: "산업부 기자",
    person2_detail:
      "현 산업부 첨단산업팀장\n전 도쿄 특파원\n반도체·글로벌 공급망 취재",
    person3_name: "이수진",
    person3_role: "국제부 기자",
    person3_detail:
      "현 국제부 외교안보팀장\n전 워싱턴 특파원\n국제정치·통상 정책 전문",
  },
  controls: [],
  steps: [
    { id: "intro", label: "소개" },
    { id: "detail", label: "상세" },
  ],
};

export const brokenPeopleImport = JSON.stringify(
  peopleImport,
  null,
  2,
).replaceAll('\\"', '"');
