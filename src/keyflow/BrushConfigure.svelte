<script lang="ts">
  import { HorizontalSlider, Indent, NumberBox, SubKeyframe, localized, say } from '@legitminh/keyflow';
  import type { Brush } from '../brush/brush';
  import { getControl } from './control';

  /** The indented row under the brush types: "configure" (the brush's own settings) and, where offered, "save". */
  let { brush, name, onedit, onsave, saveDisabled = false }: {
    brush: Brush;
    name: string;
    onedit: (patch: Partial<Brush>) => void;
    /** Save the brush file; leave out where brushes can't be saved. */
    onsave?: () => void;
    saveDisabled?: boolean;
  } = $props();

  const Control = getControl();

  /** Per-brush settings, edited with Keyflow sliders (percentages / degrees for readability). */
  const t = $derived(localized({
    en: { hardness: 'hardness', flow: 'flow', spacing: 'spacing', smoothing: 'smoothing', minSize: 'min size', ratio: 'roundness', angle: 'angle', configureName: 'configure {name}', configure: 'configure',
      value: '{name} {setting} value', slider: '{name} {setting}', pressureSize: 'pressure → size', pressureOpacity: 'pressure → opacity', pressureFlow: 'pressure → flow', save: 'save' },
    vi: { hardness: 'độ cứng', flow: 'lưu lượng', spacing: 'khoảng cách', smoothing: 'làm mượt', minSize: 'cỡ nhỏ nhất', ratio: 'độ tròn', angle: 'góc', configureName: 'tùy chỉnh {name}', configure: 'tùy chỉnh',
      value: 'giá trị {setting} của {name}', slider: '{setting} của {name}', pressureSize: 'lực nhấn → cỡ', pressureOpacity: 'lực nhấn → độ đậm', pressureFlow: 'lực nhấn → lưu lượng', save: 'lưu' },
    zh: { hardness: '硬度', flow: '流量', spacing: '间距', smoothing: '平滑', minSize: '最小大小', ratio: '圆度', angle: '角度', configureName: '配置 {name}', configure: '配置',
      value: '{name} {setting}数值', slider: '{name} {setting}', pressureSize: '压感 → 大小', pressureOpacity: '压感 → 不透明度', pressureFlow: '压感 → 流量', save: '保存' },
    'zh-Hant': { hardness: '硬度', flow: '流量', spacing: '間距', smoothing: '平滑', minSize: '最小大小', ratio: '圓度', angle: '角度', configureName: '設定 {name}', configure: '設定',
      value: '{name} {setting}數值', slider: '{name} {setting}', pressureSize: '壓感 → 大小', pressureOpacity: '壓感 → 不透明度', pressureFlow: '壓感 → 流量', save: '儲存' }
  }));
  const settings: { key: 'hardness' | 'flow' | 'spacing' | 'smoothing' | 'minSize' | 'ratio' | 'angle'; unit: string; min: number; max: number; speed: number; get: (b: Brush) => number; set: (v: number) => Partial<Brush> }[] = [
    { key: 'hardness', unit: '%', min: 0, max: 100, speed: 50, get: (b) => b.hardness * 100, set: (v) => ({ hardness: v / 100 }) },
    { key: 'flow', unit: '%', min: 1, max: 100, speed: 50, get: (b) => b.flow * 100, set: (v) => ({ flow: v / 100 }) },
    { key: 'spacing', unit: '%', min: 1, max: 100, speed: 50, get: (b) => b.spacing * 100, set: (v) => ({ spacing: v / 100 }) },
    { key: 'smoothing', unit: '%', min: 0, max: 95, speed: 50, get: (b) => b.smoothing * 100, set: (v) => ({ smoothing: v / 100 }) },
    { key: 'minSize', unit: '%', min: 0, max: 100, speed: 50, get: (b) => b.minSize * 100, set: (v) => ({ minSize: v / 100 }) },
    { key: 'ratio', unit: '%', min: 5, max: 100, speed: 50, get: (b) => b.ratio * 100, set: (v) => ({ ratio: v / 100 }) },
    { key: 'angle', unit: '°', min: -180, max: 180, speed: 90, get: (b) => b.angle, set: (v) => ({ angle: v }) }
  ];
</script>

<span class="stream-break" aria-hidden="true"></span>
<div class="brush-configure-row">
  <Indent>
    <div class="tool-stream">
      <SubKeyframe presentation="inline" label={say(t.configureName, { name })} class="brush-config-menu" closeOnOutside={false} glide>
        {#snippet triggerContent()}{t.configure}{/snippet}
        {#snippet children()}
          <div class="tool-stream">
            {#each settings as setting (setting.key)}
              <span class="pair"><span class="stream-label">{t[setting.key]}</span><NumberBox resizePause autoSelectAllContent value={Math.round(setting.get(brush))} min={setting.min} max={setting.max} step={1} width="4ch" label={say(t.value, { name, setting: t[setting.key] })}
                format={(value) => `${value}${setting.unit}`} onchange={(next: number) => onedit(setting.set(next))} /></span>
              <HorizontalSlider glide terminal value={Math.round(setting.get(brush))} min={setting.min} max={setting.max} step={1} speed={setting.speed} label={say(t.slider, { name, setting: t[setting.key] })}
                onchange={(next: number) => onedit(setting.set(next))} />
            {/each}
            <Control onclick={() => onedit({ sizePressure: !brush.sizePressure })} aria-pressed={brush.sizePressure}>{t.pressureSize}</Control>
            <Control onclick={() => onedit({ opacityPressure: !brush.opacityPressure })} aria-pressed={brush.opacityPressure}>{t.pressureOpacity}</Control>
            <Control onclick={() => onedit({ flowPressure: !brush.flowPressure })} aria-pressed={brush.flowPressure}>{t.pressureFlow}</Control>
          </div>
        {/snippet}
      </SubKeyframe>
      {#if onsave}<Control onclick={onsave} disabled={saveDisabled}>{t.save}</Control>{/if}
    </div>
  </Indent>
</div>

<style>
  .brush-configure-row { flex: 1 1 100%; min-width: 0; }
</style>
