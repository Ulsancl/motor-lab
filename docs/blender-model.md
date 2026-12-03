# Blender 시험대 모델

[motor-bench.blend](../assets/motor-bench.blend)는 절개 상태의 Blender 원본입니다. 덮개 오브젝트의 표시를 켜면 조립 상태를 볼 수 있습니다. [motor-bench.glb](../public/models/motor-bench.glb)는 앱에서 쓰는 PBR 모델입니다. 전동기 외함과 통풍 슬롯, 적층 철심, 권선과 리드, 정류자와 브러시, 베어링, 커플링, 부하 회전부, 전원과 받침대를 포함합니다.

## 다시 만들기

Node.js와 Blender 4.4.3이 설치된 Windows의 저장소 루트에서 실행합니다.

```powershell
& 'C:\Program Files\Blender Foundation\Blender 4.4\blender.exe' --background --factory-startup --python-exit-code 1 --python scripts/model-motor.py
npm test
npm run build
```

[`model-motor.py`](../scripts/model-motor.py)는 [치수 내보내기](../scripts/motor-dimensions.mjs)를 통해 앱과 같은 SI 치수와 권선 경로, 베어링 단면을 가져와 두 모델 파일을 생성합니다.

GLB 노드 이름은 앱 부품 ID와 일치합니다. `--cover` 노드는 조립·절개·분해 상태를 따릅니다. 고정 부품은 시험대 기준, 축·권선·정류자·커플링·부하 회전체는 X축 중심 기준으로 내보냅니다. 양쪽 베어링의 내·외륜, 케이지, 볼은 같은 자산에 각 위치와 구름 운동을 적용합니다.

GLB 자체에 버퍼와 소재가 포함됩니다. Vite는 `public/models`을 `dist/models`로 복사하고 Electron은 같은 번들에서 읽습니다.
