// Scene times are editorial chapters, not a continuous rainfall observation series.
const CHAPTERS = [
  {id:'dawn',label:'호우 시작',time:'새벽–이른 아침',title:'청주를 덮친 기록적 폭우',copy:'하천과 낮은 지대로 모여드는 빗물',value:'290.2',unit:'mm',metric:'이날 청주 누적 강수량 · 당일 보도 기준',cause:'집중호우 → 지표 유출 증가',eye:[108,105,130],aim:[-5,0,-5],rain:.25,flood:0},
  {id:'deluge',label:'극한 강우',time:'07:10–08:10',title:'한 시간에 91.8mm…하상도로 통제',copy:'07:30 무심천 하상도로 전면 통제',value:'91.8',unit:'mm/h',metric:'07:10–08:10 최대 한 시간 강수량',cause:'빗물 유입 증가 → 하천 수위 상승',eye:[66,57,103],aim:[0,0,4],rain:1,flood:.08},
  {id:'overflow',label:'하천 범람',time:'오전 · 범람 확산',title:'석남천 범람…저지대로 번진 물',copy:'석남천 범람·제방 유실 / 무심천은 범람 위기',value:'4.4',unit:'m',metric:'무심천 최고 수위 보도값 · 범람 위기',cause:'하천 범람 → 주변 저지대로 유입',eye:[-91,60,85],aim:[-26,0,-8],rain:.85,flood:.52},
  {id:'inundation',label:'도심 침수',time:'오전 · 도심 침수',title:'도로·주택·지하 공간으로 침수 확대',copy:'복대·가경동 저지대와 서청주 도로 통제',value:'저지대',unit:'침수',metric:'복대동 · 가경동 일대 피해 재구성',cause:'유입 지속 + 배수 한계 → 침수 확대',eye:[-65,27,62],aim:[-21,1,4],rain:.65,flood:1},
  {id:'aftermath',label:'피해와 복구',time:'정오 이후 · 피해와 복구',title:'비가 잦아든 뒤에도 계속된 피해',copy:'단수·정전 속 구조와 긴급 복구',value:'6.1',unit:'만 가구',metric:'가경·복대·강서동 일대 일시 단수 보도',cause:'생활 기반 피해 → 구조·긴급 복구',eye:[101,81,114],aim:[-16,1,-3],rain:.13,flood:.88}
];
