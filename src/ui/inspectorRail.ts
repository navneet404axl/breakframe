import {
  PALETTES,
  STYLE_LABELS,
  formatOffsetLabel,
  getActiveVariant,
  type StudioState,
  type StudioStore,
  type StudioVariant,
  type VariantId,
} from './state';
import { LOOK_PRESETS, type LookPreset } from '../../backend/base44/shared/contracts/project.ts';

export interface InspectorRailHandle {
  destroy: () => void;
  extras: HTMLElement;
  /** Shows the active cut's hero frame rendered in one look; null clears it. */
  setLookThumbnail: (look: LookPreset, dataUrl: string | null) => void;
}

export interface InspectorRailCallbacks {
  onSelectVariant: (id: VariantId) => void;
  onHeadlineChange: (id: VariantId, sfxText: string) => void;
  onPaletteChange: (paletteId: string) => void;
  onWatermarkToggle: (enabled: boolean) => void;
  onExportVariant: (id: VariantId) => void;
  onExportLook: () => void;
  onApplyLook: () => void;
  onPreviewLook: (look: LookPreset) => void;
}

interface VariantCardRefs {
  id: VariantId;
  card: HTMLElement;
  selectBtn: HTMLButtonElement;
  thumbImg: HTMLImageElement;
  labelText: Text;
  offsetEl: HTMLSpanElement;
  hookPreviewEl: HTMLDivElement;
  progressTrack: HTMLDivElement;
  progressFill: HTMLDivElement;
  exportBtn: HTMLButtonElement;
  exportPctSpan: HTMLSpanElement;
  lastExporting: boolean | null;
  lastPct: number | null;
  lastReady: boolean | null;
}

let railInstanceCounter = 0;

function formatPaletteAriaLabel(id: string): string {
  if (!id) return 'Palette';
  return `${id.charAt(0).toUpperCase()}${id.slice(1)} palette`;
}

function createVariantCard(
  variant: StudioVariant,
  callbacks: InspectorRailCallbacks,
): VariantCardRefs {
  const card = document.createElement('article');
  card.className = 'variant-card';
  card.dataset.variantId = variant.id;
  card.dataset.active = 'false';

  const selectBtn = document.createElement('button');
  selectBtn.type = 'button';
  selectBtn.className = 'variant-card-select';
  selectBtn.setAttribute('aria-pressed', 'false');
  selectBtn.addEventListener('click', () => {
    callbacks.onSelectVariant(variant.id);
  });

  const thumbBox = document.createElement('div');
  thumbBox.className = 'variant-thumb-box';

  const thumbImg = document.createElement('img');
  thumbImg.className = 'variant-thumb-img';
  thumbImg.alt = `Cut ${variant.id} hero frame`;
  thumbImg.hidden = true;
  thumbBox.append(thumbImg);

  const meta = document.createElement('div');
  meta.className = 'variant-meta';

  const metaTop = document.createElement('div');
  metaTop.className = 'variant-meta-top';

  const nameEl = document.createElement('span');
  nameEl.className = 'variant-name';

  const indexEl = document.createElement('span');
  indexEl.className = 'variant-index';
  indexEl.textContent = variant.id;

  const labelText = document.createTextNode(variant.label);
  nameEl.append(indexEl, labelText);

  const offsetEl = document.createElement('span');
  offsetEl.className = 'variant-offset';
  offsetEl.textContent = formatOffsetLabel(variant.freezeOffsetSec);

  metaTop.append(nameEl, offsetEl);

  const hookPreviewEl = document.createElement('div');
  hookPreviewEl.className = 'variant-hook-preview';
  hookPreviewEl.textContent = variant.copy.finalSfx ?? 'Copy needs review';

  meta.append(metaTop, hookPreviewEl);
  selectBtn.append(thumbBox, meta);

  const footer = document.createElement('div');
  footer.className = 'variant-card-footer';

  const progressTrack = document.createElement('div');
  progressTrack.className = 'variant-progress-track';
  progressTrack.setAttribute('role', 'progressbar');
  progressTrack.setAttribute('aria-valuemin', '0');
  progressTrack.setAttribute('aria-valuemax', '100');
  progressTrack.hidden = true;

  const progressFill = document.createElement('div');
  progressFill.className = 'variant-progress-fill';
  progressFill.style.width = '0%';
  progressTrack.append(progressFill);

  const exportBtn = document.createElement('button');
  exportBtn.type = 'button';
  exportBtn.className = 'variant-export-btn';
  exportBtn.textContent = 'Export';
  exportBtn.setAttribute('aria-label', `Export cut ${variant.id} as WebM`);
  exportBtn.addEventListener('click', () => {
    callbacks.onExportVariant(variant.id);
  });

  const exportPctSpan = document.createElement('span');
  exportPctSpan.className = 'tabular';

  footer.append(progressTrack, exportBtn);
  card.append(selectBtn, footer);

  return {
    id: variant.id,
    card,
    selectBtn,
    thumbImg,
    labelText,
    offsetEl,
    hookPreviewEl,
    progressTrack,
    progressFill,
    exportBtn,
    exportPctSpan,
    lastExporting: null,
    lastPct: null,
    lastReady: null,
  };
}

function updateVariantCard(refs: VariantCardRefs, variant: StudioVariant, isActive: boolean): void {
  refs.card.dataset.active = isActive ? 'true' : 'false';
  refs.selectBtn.setAttribute('aria-pressed', isActive ? 'true' : 'false');

  if (refs.labelText.data !== variant.label) {
    refs.labelText.data = variant.label;
  }

  const offsetText = formatOffsetLabel(variant.freezeOffsetSec);
  if (refs.offsetEl.textContent !== offsetText) {
    refs.offsetEl.textContent = offsetText;
  }

  const finalCopy = variant.copy.finalSfx ?? 'Copy needs review';
  if (refs.hookPreviewEl.textContent !== finalCopy) {
    refs.hookPreviewEl.textContent = finalCopy;
  }

  if (variant.thumbnailDataUrl) {
    if (refs.thumbImg.getAttribute('src') !== variant.thumbnailDataUrl) {
      refs.thumbImg.src = variant.thumbnailDataUrl;
    }
    refs.thumbImg.hidden = false;
  } else {
    if (refs.thumbImg.hasAttribute('src')) {
      refs.thumbImg.removeAttribute('src');
    }
    refs.thumbImg.hidden = true;
  }

  const isExporting = Boolean(variant.isExporting);
  const pct = isExporting
    ? Math.max(0, Math.min(100, Math.round(variant.exportProgress ?? 0)))
    : 0;
  const isReady = !isExporting && Boolean(variant.exportBlob);

  if (isExporting) {
    if (refs.lastExporting !== true || refs.lastPct !== pct) {
      refs.progressTrack.hidden = false;
      refs.progressTrack.setAttribute('aria-valuenow', String(pct));
      refs.progressFill.style.width = `${pct}%`;

      refs.exportBtn.disabled = true;
      refs.exportBtn.setAttribute('aria-busy', 'true');
      refs.exportBtn.removeAttribute('data-ready');

      refs.exportPctSpan.textContent = `${pct}%`;
      if (refs.lastExporting !== true) {
        refs.exportBtn.replaceChildren(refs.exportPctSpan);
      }
    }
  } else if (refs.lastExporting !== false || refs.lastReady !== isReady) {
    refs.progressTrack.hidden = true;
    refs.progressTrack.removeAttribute('aria-valuenow');
    refs.progressFill.style.width = '0%';

    refs.exportBtn.disabled = false;
    refs.exportBtn.removeAttribute('aria-busy');
    if (isReady) {
      refs.exportBtn.setAttribute('data-ready', 'true');
    } else {
      refs.exportBtn.removeAttribute('data-ready');
    }
    refs.exportBtn.textContent = 'Export';
  }

  refs.lastExporting = isExporting;
  refs.lastPct = pct;
  refs.lastReady = isReady;

  if (variant.exportError) {
    refs.exportBtn.title = variant.exportError;
  } else {
    refs.exportBtn.removeAttribute('title');
  }
  refs.exportBtn.disabled = isExporting || !variant.copy.finalSfx?.trim();
}

export function mountInspectorRail(
  container: HTMLElement,
  store: StudioStore,
  callbacks: InspectorRailCallbacks,
): InspectorRailHandle {
  const instanceId = ++railInstanceCounter;
  const headlineInputId = `inspector-headline-${instanceId}`;
  const paletteLabelId = `inspector-palette-${instanceId}`;
  const watermarkLabelId = `inspector-watermark-${instanceId}`;

  const rail = document.createElement('aside');
  rail.className = 'inspector-rail';
  rail.setAttribute('aria-label', 'Variants and controls');

  const lookSection = document.createElement('section');
  lookSection.className = 'rail-section look-preview';
  lookSection.setAttribute('aria-label', 'Look preview');
  const lookHeading = document.createElement('div');
  lookHeading.className = 'rail-heading';
  const lookTitle = document.createElement('span');
  lookHeading.append(lookTitle);
  const lookCard = document.createElement('div');
  lookCard.className = 'studio-workflow-card';
  const lookActions = document.createElement('div');
  lookActions.className = 'studio-workflow-row';
  const exportLook = document.createElement('button');
  exportLook.type = 'button';
  exportLook.className = 'variant-export-btn look-export-btn';
  exportLook.addEventListener('click', callbacks.onExportLook);
  const applyLook = document.createElement('button');
  applyLook.type = 'button';
  applyLook.addEventListener('click', callbacks.onApplyLook);
  const lookError = document.createElement('p');
  lookError.className = 'studio-workflow-note';
  lookError.setAttribute('role', 'status');
  lookActions.append(exportLook, applyLook);
  lookCard.append(lookActions, lookError);
  lookSection.append(lookHeading, lookCard);

  const variantsSection = document.createElement('section');
  variantsSection.className = 'rail-section';

  const variantsHeading = document.createElement('div');
  variantsHeading.className = 'rail-heading';
  const variantsTitle = document.createElement('span');
  variantsTitle.textContent = 'Ballot cuts';
  variantsHeading.append(variantsTitle);

  const cardsContainer = document.createElement('div');
  cardsContainer.className = 'variant-cards';

  const cardMap = new Map<VariantId, VariantCardRefs>();
  for (const variant of store.getState().variants) {
    const refs = createVariantCard(variant, callbacks);
    cardMap.set(variant.id, refs);
    cardsContainer.append(refs.card);
  }

  variantsSection.append(variantsHeading, cardsContainer);

  // Looks: the active cut's hero frame in all five looks, side by side.
  const looksSection = document.createElement('section');
  looksSection.className = 'rail-section';
  const looksHeading = document.createElement('div');
  looksHeading.className = 'rail-heading';
  const looksTitle = document.createElement('span');
  looksHeading.append(looksTitle);
  const looksGrid = document.createElement('div');
  looksGrid.className = 'look-grid';
  looksGrid.setAttribute('role', 'group');
  const lookTiles = new Map<LookPreset, { tile: HTMLButtonElement; img: HTMLImageElement; tag: HTMLElement }>();
  for (const look of LOOK_PRESETS) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'look-tile';
    tile.setAttribute('aria-pressed', 'false');
    const frame = document.createElement('span');
    frame.className = 'look-tile-frame';
    const img = document.createElement('img');
    img.alt = '';
    img.hidden = true;
    const tag = document.createElement('span');
    tag.className = 'look-tile-tag';
    frame.append(img, tag);
    const name = document.createElement('span');
    name.className = 'look-tile-name';
    name.textContent = STYLE_LABELS[look];
    tile.append(frame, name);
    tile.addEventListener('click', () => callbacks.onPreviewLook(look));
    lookTiles.set(look, { tile, img, tag });
    looksGrid.append(tile);
  }
  looksSection.append(looksHeading, looksGrid);

  // Section 2: Controls Card
  const controlsSection = document.createElement('section');
  controlsSection.className = 'rail-section';

  const controlsHeading = document.createElement('div');
  controlsHeading.className = 'rail-heading';
  const controlsTitle = document.createElement('span');
  controlsTitle.textContent = 'Controls';
  controlsHeading.append(controlsTitle);

  const controlsCard = document.createElement('div');
  controlsCard.className = 'rail-controls-card';

  // Headline input
  const headlineField = document.createElement('div');
  headlineField.className = 'control-field';

  const headlineLabel = document.createElement('label');
  headlineLabel.className = 'control-label';
  headlineLabel.htmlFor = headlineInputId;
  headlineLabel.textContent = 'Headline';

  const headlineInput = document.createElement('input');
  headlineInput.id = headlineInputId;
  headlineInput.className = 'control-input';
  headlineInput.type = 'text';
  headlineInput.maxLength = 48;
  headlineInput.autocomplete = 'off';
  headlineInput.spellcheck = false;
  headlineInput.addEventListener('input', () => {
    const activeVariant = getActiveVariant(store.getState());
    callbacks.onHeadlineChange(activeVariant.id, headlineInput.value);
  });
  headlineField.append(headlineLabel, headlineInput);
  const copyStatus = document.createElement('p');
  copyStatus.className = 'studio-workflow-note';
  copyStatus.setAttribute('aria-live', 'polite');
  const directorNote = document.createElement('p');
  directorNote.className = 'studio-workflow-note';
  headlineField.append(copyStatus, directorNote);

  // Palette swatches
  const paletteField = document.createElement('div');
  paletteField.className = 'control-field';

  const paletteLabel = document.createElement('span');
  paletteLabel.className = 'control-label';
  paletteLabel.id = paletteLabelId;
  paletteLabel.textContent = 'Palette';

  const swatchesRow = document.createElement('div');
  swatchesRow.className = 'palette-swatches';
  swatchesRow.setAttribute('role', 'group');
  swatchesRow.setAttribute('aria-labelledby', paletteLabelId);

  const swatchButtons = new Map<string, HTMLButtonElement>();
  const kitSwatch = document.createElement('button');
  kitSwatch.type = 'button';
  kitSwatch.className = 'palette-swatch';
  kitSwatch.setAttribute('aria-label', 'Brand kit colors');
  kitSwatch.dataset.label = 'Kit';
  kitSwatch.addEventListener('click', () => callbacks.onPaletteChange('kit'));
  swatchButtons.set('kit', kitSwatch);
  swatchesRow.append(kitSwatch);
  for (const palette of PALETTES) {
    const swatchBtn = document.createElement('button');
    swatchBtn.type = 'button';
    swatchBtn.className = 'palette-swatch';
    swatchBtn.dataset.paletteId = palette.id;
    swatchBtn.dataset.label = palette.id.charAt(0).toUpperCase() + palette.id.slice(1);
    swatchBtn.setAttribute('aria-label', formatPaletteAriaLabel(palette.id));
    swatchBtn.setAttribute('aria-pressed', 'false');
    swatchBtn.style.setProperty('--swatch-color', palette.swatchHex);
    swatchBtn.addEventListener('click', () => {
      callbacks.onPaletteChange(palette.id);
    });
    swatchButtons.set(palette.id, swatchBtn);
    swatchesRow.append(swatchBtn);
  }

  paletteField.append(paletteLabel, swatchesRow);

  // Watermark switch
  const watermarkRow = document.createElement('div');
  watermarkRow.className = 'toggle-row';

  const watermarkLabel = document.createElement('span');
  watermarkLabel.className = 'control-label';
  watermarkLabel.id = watermarkLabelId;
  watermarkLabel.textContent = 'Watermark';

  const watermarkBtn = document.createElement('button');
  watermarkBtn.type = 'button';
  watermarkBtn.className = 'switch-btn';
  watermarkBtn.setAttribute('role', 'switch');
  watermarkBtn.setAttribute('aria-checked', 'false');
  watermarkBtn.setAttribute('aria-labelledby', watermarkLabelId);

  const watermarkThumb = document.createElement('span');
  watermarkThumb.className = 'switch-thumb';
  watermarkThumb.setAttribute('aria-hidden', 'true');
  watermarkBtn.append(watermarkThumb);

  watermarkBtn.addEventListener('click', () => {
    callbacks.onWatermarkToggle(!store.getState().showWatermark);
  });

  watermarkRow.append(watermarkLabel, watermarkBtn);

  controlsCard.append(headlineField, paletteField, watermarkRow);
  controlsSection.append(controlsHeading, controlsCard);
  const extras = document.createElement('div');
  extras.className = 'studio-workflow-stack';
  rail.append(looksSection, lookSection, variantsSection, controlsSection, extras);
  container.append(rail);

  let lastSyncedVariantId: VariantId | null = null;

  function render(state: StudioState): void {
    for (const variant of state.variants) {
      const refs = cardMap.get(variant.id);
      if (refs) {
        updateVariantCard(refs, variant, variant.id === state.activeVariantId);
      }
    }

    const activeVariant = getActiveVariant(state);
    const look = state.lookPreview;
    const looksText = `Looks for cut ${activeVariant.id}`;
    if (looksTitle.textContent !== looksText) looksTitle.textContent = looksText;
    looksGrid.setAttribute('aria-label', looksText);
    const shown = look?.stylePreset ?? activeVariant.stylePreset;
    for (const [preset, refs] of lookTiles) {
      const inCut = preset === activeVariant.stylePreset;
      refs.tile.setAttribute('aria-pressed', String(preset === shown));
      refs.tile.dataset.inCut = String(inCut);
      refs.tile.disabled = !state.video || state.isAnalyzing;
      const tagText = inCut ? `In ${activeVariant.id}` : preset === shown ? 'Preview' : '';
      if (refs.tag.textContent !== tagText) refs.tag.textContent = tagText;
      refs.tag.hidden = !tagText;
    }
    lookSection.hidden = !look;
    if (look) {
      const label = STYLE_LABELS[look.stylePreset];
      const title = `${label} preview`;
      if (lookTitle.textContent !== title) lookTitle.textContent = title;
      const exporting = look.progress !== undefined;
      const exportText = exporting ? `Rendering · ${look.progress}%` : 'Export WebM';
      if (exportLook.textContent !== exportText) exportLook.textContent = exportText;
      exportLook.setAttribute('aria-label', `Export ${label} WebM`);
      exportLook.setAttribute('aria-busy', String(exporting));
      exportLook.disabled = !state.video || state.isAnalyzing || exporting || !activeVariant.copy.finalSfx?.trim();
      applyLook.hidden = look.stylePreset === activeVariant.stylePreset;
      applyLook.disabled = !state.video || state.isAnalyzing || exporting;
      const applyText = `Use for cut ${activeVariant.id}`;
      if (applyLook.textContent !== applyText) applyLook.textContent = applyText;
      lookError.hidden = !look.error;
      if (lookError.textContent !== (look.error ?? '')) lookError.textContent = look.error ?? '';
    }
    const variantChanged = activeVariant.id !== lastSyncedVariantId;
    if (variantChanged || document.activeElement !== headlineInput) {
      if (headlineInput.value !== activeVariant.copy.draftSfx) {
        headlineInput.value = activeVariant.copy.draftSfx;
      }
    }
    lastSyncedVariantId = activeVariant.id;
    const { copy } = activeVariant;
    const feedback = copy.wasBlocked
      ? `${copy.blockedReason} ${copy.finalSfx ? `Rendered as “${copy.finalSfx}”.` : 'Enter compliant copy to export.'}`
      : '';
    if (copyStatus.textContent !== feedback) copyStatus.textContent = feedback;
    copyStatus.hidden = !feedback;
    const note = activeVariant.directorNote ? `Director note · ${activeVariant.directorNote}` : '';
    if (directorNote.textContent !== note) directorNote.textContent = note;
    directorNote.hidden = !note;
    kitSwatch.style.setProperty('--swatch-color', state.brandLook.primaryHex);

    for (const [paletteId, btn] of swatchButtons) {
      btn.setAttribute('aria-pressed', paletteId === state.activePaletteId ? 'true' : 'false');
    }

    watermarkBtn.setAttribute('aria-checked', state.showWatermark ? 'true' : 'false');
  }

  render(store.getState());
  const unsubscribe = store.subscribe((state) => {
    render(state);
  });

  return {
    extras,
    setLookThumbnail(preset, dataUrl) {
      const refs = lookTiles.get(preset);
      if (!refs) return;
      if (dataUrl) {
        if (refs.img.getAttribute('src') !== dataUrl) refs.img.src = dataUrl;
        refs.img.hidden = false;
      } else {
        refs.img.removeAttribute('src');
        refs.img.hidden = true;
      }
    },
    destroy() {
      unsubscribe();
      rail.remove();
    },
  };
}
