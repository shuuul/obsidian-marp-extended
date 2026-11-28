import { ItemView, Notice, parseLinktext, setIcon, type WorkspaceLeaf, type MarkdownView, type TFile } from 'obsidian';
import { EditorView } from '@codemirror/view';
import type { Marp } from '@marp-team/marp-core'
import { browser, type MarpCoreBrowser } from '@marp-team/marp-core/browser'

import type { MarpExtendedSettings } from '../utilities/settings'
import { FilePath } from '../utilities/filePath'
import { ThemeManager } from '../utilities/themeManager';
import { createMarpEngine } from '../runtime/marpEngine';
import { ThemeAssetCache } from '../utilities/themeAssetCache';
import { exportWithNotice } from '../utilities/marpExport';
import {
    loadMarpPreparationContext,
    prepareMarpDeck,
    serializeMarpDeckStyles,
} from '../utilities/marpPreparation';
import {
    PREVIEW_ZOOM_RESET,
    clampPreviewZoom,
    formatPreviewZoom,
    getPreviewZoomFitScale,
    isPreviewZoomWheel,
    zoomPreviewByStep,
    zoomPreviewFromWheel,
} from '../utilities/previewZoom'
import { handlePreviewLinkActivation } from '../utilities/previewLinks'
import {
	alignScrollerToScreenY,
	getPreviewSlideAlignLine,
	getPreviewSlideStartLine,
	getPreviewSourceRange,
	getReadingViewScrollContainer,
	scrollReadingViewToSourceLine,
} from '../utilities/previewSync';

export const MARP_PREVIEW_VIEW = 'marp-preview-view';
const PREVIEW_PROFILE_STORAGE_KEY = 'marp-extended-profile';
let marpBrowserPolyfillReady = false;
const PREVIEW_IFRAME_STYLE = `
html,
body {
	background: transparent;
	height: 100%;
	margin: 0;
	min-height: 0;
	overflow: hidden;
	padding: 0;
	width: 100%;
}
#__marp-vscode {
	transform: scale(var(--marp-extended-preview-zoom, 1));
	transform-origin: top left;
	width: max-content;
}
#__marp-vscode > [data-marp-vscode-slide-wrapper] {
	display: block;
}
#__marp-vscode > [data-marp-vscode-slide-wrapper] > svg {
	display: block;
	height: 100%;
	width: 100%;
}
[data-marpit-fragment] { visibility: hidden; }
[data-marpit-fragment][data-marp-extended-revealed="true"] { visibility: visible; }
section .mermaid-diagram-container.mermaid-diagram {
	align-items: center;
	box-sizing: border-box;
	display: flex;
	flex-direction: column;
	gap: 0.35em;
	justify-content: center;
	margin: 0.5rem auto 0;
	max-width: 100%;
	width: fit-content;
}
section .mermaid-diagram-container.mermaid-diagram[data-mermaid-renderer="mermaid"] {
	overflow: hidden;
	width: 100%;
}
section .mermaid-diagram-container.mermaid-diagram img,
section .mermaid-diagram-container.mermaid-diagram svg,
section .mermaid-diagram-container.mermaid-diagram embed {
	display: block;
	height: auto;
	max-height: min(70vh, 640px);
	max-width: 100%;
	width: auto;
}
section .mermaid-diagram-container.mermaid-diagram[data-mermaid-renderer="beautiful-mermaid"] svg path,
section .mermaid-diagram-container.mermaid-diagram[data-mermaid-renderer="beautiful-mermaid"] svg circle,
section .mermaid-diagram-container.mermaid-diagram[data-mermaid-renderer="beautiful-mermaid"] svg ellipse,
section .mermaid-diagram-container.mermaid-diagram[data-mermaid-renderer="beautiful-mermaid"] svg rect,
section .mermaid-diagram-container.mermaid-diagram[data-mermaid-renderer="beautiful-mermaid"] svg polygon {
	stroke-width: 2px;
}
section .mermaid-diagram-container.mermaid-diagram svg text {
	font-weight: 600;
}
section .mermaid-diagram-container.mermaid-diagram figcaption {
	color: currentColor;
	font-size: 0.65em;
	line-height: 1.3;
	opacity: 0.72;
	text-align: center;
}
`;

type PreviewDetachKey = 'iframeZoom' | 'iframeLink' | 'scroll' | 'notesResize';
type PreviewFrameKey = 'zoomApply' | 'scroll';

/**
 * Owns the detachable listeners, animation-frame handles, and the resize
 * observer accumulated while a preview session is open, so onClose can tear
 * everything down with a single dispose().
 */
class PreviewSessionResources {
    private detaches = new Map<PreviewDetachKey, () => void>();
    private frames = new Map<PreviewFrameKey, number>();
    private observer: ResizeObserver | undefined;

    setDetach(key: PreviewDetachKey, detach: (() => void) | undefined): void {
        this.detaches.get(key)?.();
        if (detach) {
            this.detaches.set(key, detach);
        } else {
            this.detaches.delete(key);
        }
    }

    getFrame(key: PreviewFrameKey): number | undefined {
        return this.frames.get(key);
    }

    setFrame(key: PreviewFrameKey, frame: number | undefined): void {
        const existing = this.frames.get(key);
        if (existing !== undefined) {
            // Cancelling an already-fired frame id is a harmless no-op.
            window.cancelAnimationFrame(existing);
        }
        if (frame !== undefined) {
            this.frames.set(key, frame);
        } else {
            this.frames.delete(key);
        }
    }

    setObserver(observer: ResizeObserver | undefined): void {
        if (observer !== this.observer) {
            this.observer?.disconnect();
        }
        this.observer = observer;
    }

    dispose(): void {
        this.setObserver(undefined);
        for (const frame of this.frames.values()) {
            window.cancelAnimationFrame(frame);
        }
        this.frames.clear();
        for (const detach of this.detaches.values()) {
            detach();
        }
        this.detaches.clear();
    }
}

export class MarpPreviewView extends ItemView  {
    private marpBrowser: MarpCoreBrowser | undefined;
    private previewContainerEl: HTMLElement | undefined;
    private previewIframeEl: HTMLIFrameElement | undefined;
    private previewSlideEls: HTMLElement[] = [];
    private previewMaxSlideWidth = 0;
    private readonly session = new PreviewSessionResources();
    private previewZoom = PREVIEW_ZOOM_RESET;
    private previewZoomFitScale = PREVIEW_ZOOM_RESET;
    private zoomLabelEl: HTMLElement | undefined;
    private syncPreviewButtonEl: HTMLButtonElement | undefined;
    private syncPreviewEnabled = true;
    private activeSlideIndex = 0;
    private fragmentRevealCounts: number[] = [];
    private fragmentTotals: number[] = [];
    private presenterComments: string[][] = [];
    private presenterNotesVisible = false;
    private notesToggleButtonEl: HTMLButtonElement | undefined;
    private presenterNotesEl: HTMLElement | undefined;
    private presenterNotesBodyEl: HTMLElement | undefined;
    private presenterNotesResizeEl: HTMLElement | undefined;
    private presenterNotesHeight: number | undefined;
    private ignoreFollowerSyncUntil = 0;
    private previewCommitQueue: Promise<void> = Promise.resolve();
    private displaySlidesRevision = 0;
    private previewProfileMeasureCounter = 0;
    private sourceSelectionFlashTimeout: number | undefined;
    private cachedThemeCss: string[] | undefined;
    private cachedMarp: Marp | undefined;
    private themeAssetCache: ThemeAssetCache;
    private settings : MarpExtendedSettings;
    private pluginDir: string | undefined;

    private file : TFile | null = null;
    private sourceView: MarkdownView | undefined;

    constructor(settings: MarpExtendedSettings, leaf: WorkspaceLeaf, pluginDir?: string) {
        super(leaf);

        this.settings = settings;
        this.pluginDir = pluginDir;
        this.themeAssetCache = new ThemeAssetCache(this.app);
    }

    private createMarp(): Marp {
        return createMarpEngine({
            container: { tag: 'div', id: '__marp-vscode' },
            slideContainer: { tag: 'div', 'data-marp-vscode-slide-wrapper': '' },
        });
    }

    private async loadThemeCss(): Promise<string[]> {
        const themeManager = new ThemeManager(this.app);
        return themeManager.loadThemeCss();
    }

    /**
     * Clears the cached theme CSS and Marp engine so the next render rebuilds
     * them from the current theme files. Called when theme-related settings
     * change and whenever the view opens.
     */
    invalidatePreviewCaches(): void {
        this.cachedMarp = undefined;
        this.cachedThemeCss = undefined;
    }

    private async getThemeCss(): Promise<string[]> {
        if (this.cachedThemeCss) {
            return this.cachedThemeCss;
        }
        return this.loadThemeCss();
    }

    private getMarpEngine(themeCss: string[]): Marp {
        if (this.cachedMarp && this.cachedThemeCss === themeCss) {
            return this.cachedMarp;
        }

        // themeSet.add() mutates the engine, so themes are only ever added to a
        // freshly constructed instance; a cached engine is never re-registered.
        const marp = this.createMarp();
        themeCss.forEach((content) => {
            marp.themeSet.add(content);
        });
        this.cachedThemeCss = themeCss;
        this.cachedMarp = marp;
        return marp;
    }

    getViewType() {
        return MARP_PREVIEW_VIEW;
    }

    getDisplayText() {
        return 'Deck preview';
    }

    getIcon() {
        return 'slides-preview-marp';
    }

    async onOpen() {
        // console.log("marp slide onopen");

        this.invalidatePreviewCaches();
        this.contentEl.empty();
        this.contentEl.addClass('marp-extended-preview-root');
        this.addPreviewToolbar(this.contentEl);
        this.previewContainerEl = this.contentEl.createDiv({ cls: 'marp-extended-preview-content' });
        this.previewIframeEl = this.previewContainerEl.createEl('iframe', {
            cls: 'marp-extended-preview-iframe',
            attr: {
                title: 'Marp slide preview',
                sandbox: 'allow-same-origin',
            },
        });
        this.presenterNotesEl = this.contentEl.createDiv({ cls: 'marp-extended-presenter-notes' });
        this.presenterNotesEl.id = 'marp-extended-presenter-notes';
        this.presenterNotesEl.setAttribute('role', 'region');
        this.presenterNotesEl.setAttribute('aria-label', 'Presenter notes');
        this.presenterNotesResizeEl = this.presenterNotesEl.createDiv({
            cls: 'marp-extended-presenter-notes-resize',
            attr: {
                role: 'separator',
                'aria-orientation': 'horizontal',
                'aria-label': 'Resize presenter notes',
            },
        });
        this.presenterNotesBodyEl = this.presenterNotesEl.createDiv({ cls: 'marp-extended-presenter-notes-body' });
        this.registerPresenterNotesResize();
        this.registerPreviewScrollTracking();
        this.registerPreviewZoomGesture();
        this.registerPreviewZoomResizeObserver();

        this.addActions();
    }

    async onClose() {
        this.displaySlidesRevision += 1;
        if (this.sourceSelectionFlashTimeout !== undefined) {
            window.clearTimeout(this.sourceSelectionFlashTimeout);
            this.sourceSelectionFlashTimeout = undefined;
        }
        this.session.dispose();
        this.previewSlideEls = [];
        this.previewMaxSlideWidth = 0;
        marpBrowserPolyfillReady = false;
        this.marpBrowser = undefined;
        this.previewIframeEl = undefined;
    }

    async onChange(view : MarkdownView) {
        void this.displaySlides(view);
    }

    onLineChanged(slideIndex: number): void {
        const targetSlideIndex = Math.max(0, slideIndex);
        const slide = this.previewSlideEls[targetSlideIndex];

        if (!slide) {
            return;
        }

        this.activeSlideIndex = targetSlideIndex;
        this.applyPreviewState();
        this.ignoreFollowerSync();
        this.revealPreviewSlide(slide);
    }

    private revealPreviewSlide(slide: HTMLElement): void {
        const container = this.previewContainerEl;
        const iframe = this.previewIframeEl;
        if (!container || !iframe || container.clientHeight <= 0) return;

        const containerTop = container.getBoundingClientRect().top;
        const containerBottom = containerTop + container.clientHeight;
        const iframeTop = iframe.getBoundingClientRect().top;
        const slideRect = slide.getBoundingClientRect();
        const slideTop = iframeTop + slideRect.top;
        const slideBottom = iframeTop + slideRect.bottom;

        if (slideBottom > containerTop && slideTop < containerBottom) return;

        const targetScrollTop = container.scrollTop + slideTop - containerTop;
        const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
        container.scrollTop = Math.min(Math.max(0, targetScrollTop), maxScrollTop);
    }

    nextFragment(): void {
        const total = this.fragmentTotals[this.activeSlideIndex] ?? 0;
        const count = this.fragmentRevealCounts[this.activeSlideIndex] ?? 0;
        if (count >= total) return;
        this.fragmentRevealCounts[this.activeSlideIndex] = count + 1;
        this.applyPreviewState();
    }

    previousFragment(): void {
        const count = this.fragmentRevealCounts[this.activeSlideIndex] ?? 0;
        if (count <= 0) return;
        this.fragmentRevealCounts[this.activeSlideIndex] = count - 1;
        this.applyPreviewState();
    }

    resetActiveSlideFragments(): void {
        if ((this.fragmentRevealCounts[this.activeSlideIndex] ?? 0) === 0) return;
        this.fragmentRevealCounts[this.activeSlideIndex] = 0;
        this.applyPreviewState();
    }

    togglePresenterNotes(): void {
        this.presenterNotesVisible = !this.presenterNotesVisible;
        this.applyPreviewState();
    }

    isSyncPreviewEnabled() {
        return this.syncPreviewEnabled;
    }

    isIgnoringFollowerSync(): boolean {
        return this.shouldIgnoreFollowerSync();
    }

    getActiveSlideIndex(): number {
        return this.activeSlideIndex;
    }

    isDisplayingFile(file: TFile) {
        return this.file?.path === file.path;
    }

    addPreviewToolbar(container: HTMLElement) {
        const toolbar = container.createDiv({ cls: 'marp-extended-preview-toolbar' });
        this.addSyncPreviewToolbarButton(toolbar);
        this.addZoomToolbarControls(toolbar);
        this.addPresenterNotesToolbarButton(toolbar);
        this.addPreviewToolbarButton(toolbar, 'code-glyph', 'Export as HTML', 'html');
        this.addPreviewToolbarButton(toolbar, 'slides-marp-export-pdf', 'Export as PDF', 'pdf');
        this.addPreviewToolbarButton(toolbar, 'slides-marp-export-pptx', 'Export as PPTX', 'pptx');
        this.addPreviewToolbarButton(toolbar, 'slides-marp-slide-present', 'Preview slides', 'preview');
    }

    private addSyncPreviewToolbarButton(toolbar: HTMLElement) {
        this.syncPreviewButtonEl = toolbar.createEl('button', {
            cls: 'marp-extended-preview-toolbar-button marp-extended-preview-sync-button',
            attr: {
                type: 'button',
            },
        });
        this.syncPreviewButtonEl.addEventListener('click', () => {
            this.syncPreviewEnabled = !this.syncPreviewEnabled;
            this.updateSyncPreviewToolbarButton();
        });
        this.updateSyncPreviewToolbarButton();
    }

    private addZoomToolbarControls(toolbar: HTMLElement): void {
        const zoomControls = toolbar.createDiv({ cls: 'marp-extended-preview-zoom-controls' });
        const zoomOutButton = zoomControls.createEl('button', {
            cls: 'marp-extended-preview-toolbar-button',
            text: '−',
            attr: {
                'aria-label': 'Zoom out',
                title: 'Zoom out',
                type: 'button',
            },
        });
        this.registerDomEvent(zoomOutButton, 'click', () => {
            this.setPreviewZoom(zoomPreviewByStep(this.previewZoom, -1));
        });

        this.zoomLabelEl = zoomControls.createSpan({
            cls: 'marp-extended-preview-zoom-label',
            text: formatPreviewZoom(this.previewZoom),
        });
        this.zoomLabelEl.setAttribute('aria-live', 'polite');

        const zoomInButton = zoomControls.createEl('button', {
            cls: 'marp-extended-preview-toolbar-button',
            text: '+',
            attr: {
                'aria-label': 'Zoom in',
                title: 'Zoom in',
                type: 'button',
            },
        });
        this.registerDomEvent(zoomInButton, 'click', () => {
            this.setPreviewZoom(zoomPreviewByStep(this.previewZoom, 1));
        });

        const fitWidthButton = zoomControls.createEl('button', {
            cls: 'marp-extended-preview-toolbar-button marp-extended-preview-fit-width-button',
            attr: {
                'aria-label': 'Fit to width',
                title: 'Fit to width',
                type: 'button',
            },
        });
        setIcon(fitWidthButton, 'slides-marp-fit-width');
        this.registerDomEvent(fitWidthButton, 'click', () => {
            this.setPreviewZoom(PREVIEW_ZOOM_RESET);
        });

        this.applyPreviewZoom();
    }

    private addPresenterNotesToolbarButton(toolbar: HTMLElement): void {
        this.notesToggleButtonEl = toolbar.createEl('button', {
            cls: 'marp-extended-preview-toolbar-button',
            attr: {
                'aria-controls': 'marp-extended-presenter-notes',
                'aria-label': 'Toggle presenter notes',
                title: 'Toggle presenter notes',
                type: 'button',
            },
        });
        setIcon(this.notesToggleButtonEl, 'notebook-text');
        this.registerDomEvent(this.notesToggleButtonEl, 'click', () => this.togglePresenterNotes());
        this.applyPreviewState();
    }

    private updateSyncPreviewToolbarButton() {
        if (!this.syncPreviewButtonEl) {
            return;
        }

        const title = this.syncPreviewEnabled ? 'Sync preview: on' : 'Sync preview: off';
        this.syncPreviewButtonEl.empty();
        this.syncPreviewButtonEl.classList.toggle('is-enabled', this.syncPreviewEnabled);
        this.syncPreviewButtonEl.setAttribute('aria-label', title);
        this.syncPreviewButtonEl.setAttribute('aria-pressed', String(this.syncPreviewEnabled));
        this.syncPreviewButtonEl.setAttribute('title', title);
        setIcon(this.syncPreviewButtonEl, this.syncPreviewEnabled ? 'link' : 'unlink');
    }

    private addPreviewToolbarButton(toolbar: HTMLElement, icon: string, title: string, type: string) {
        const button = toolbar.createEl('button', {
            cls: 'marp-extended-preview-toolbar-button',
            attr: {
                'aria-label': title,
                title,
                type: 'button',
            },
        });
        setIcon(button, icon);
        button.addEventListener('click', () => {
            void this.exportFile(type);
        });
    }

    private applyPreviewZoom(): void {
        if (this.previewContainerEl) {
            this.updatePreviewSlideLayout();

            const availableWidth = this.previewContainerEl.clientWidth;
            const hasLayout = availableWidth > 0 && this.previewMaxSlideWidth > 0;
            if (hasLayout) {
                this.previewZoomFitScale = getPreviewZoomFitScale(availableWidth, this.previewMaxSlideWidth);
            }
            const effectiveZoom = this.previewZoom * this.previewZoomFitScale;
            this.previewContainerEl.style.setProperty('--marp-extended-preview-zoom', String(effectiveZoom));
            this.getPreviewDocument()?.documentElement?.style.setProperty(
                '--marp-extended-preview-zoom',
                String(effectiveZoom),
            );

            if (hasLayout) {
                this.syncPreviewIframeSize(effectiveZoom);
            } else {
                this.schedulePreviewZoomApply();
            }
        }

        if (!this.zoomLabelEl) {
            return;
        }

        const formattedZoom = formatPreviewZoom(this.previewZoom);
        this.zoomLabelEl.setText(formattedZoom);
        this.zoomLabelEl.setAttribute('aria-label', `Preview zoom ${formattedZoom}`);
    }

    private schedulePreviewZoomApply(): void {
        if (this.session.getFrame('zoomApply') !== undefined) {
            return;
        }
        this.session.setFrame('zoomApply', window.requestAnimationFrame(() => {
            this.session.setFrame('zoomApply', undefined);
            this.applyPreviewZoom();
        }));
    }


    private getPreviewDocument(): Document | null {
        return this.previewIframeEl?.contentDocument ?? null;
    }

    private ensureMarpBrowser(doc: Document): void {
        if (this.marpBrowser) {
            this.marpBrowser.update();
            return;
        }

        if (marpBrowserPolyfillReady) {
            return;
        }

        try {
            this.marpBrowser = browser(doc);
            marpBrowserPolyfillReady = true;
        } catch (error) {
            // marp-core registers its custom elements on the host window's
            // registry, which survives plugin reloads and rejects re-definition.
            // The polyfill is not load-bearing for the iframe preview (sizing is
            // driven by applyPreviewZoom), so suppress the error to keep the
            // render and zoom path running.
            console.warn('Marp Core browser polyfill skipped:', error);
            marpBrowserPolyfillReady = true;
        }
    }

    private async renderPreviewDocument(html: string): Promise<void> {
        const iframe = this.previewIframeEl;
        if (!iframe) {
            return;
        }

        const doc = iframe.contentDocument;
        if (!doc?.getElementById('__marp-vscode')) {
            await this.loadPreviewSrcdoc(html);
            const loadedDoc = iframe.contentDocument;
            if (!loadedDoc) {
                throw new Error('Preview iframe document is unavailable.');
            }
            this.ensureMarpBrowser(loadedDoc);
            this.registerPreviewIframeLinkHandler();
            return;
        }

        const parsed = new DOMParser().parseFromString(html, 'text/html');
        doc.head.replaceChildren(
            ...Array.from(parsed.head.childNodes, (node) => node.cloneNode(true)),
        );
        doc.body.replaceChildren(
            ...Array.from(parsed.body.childNodes, (node) => node.cloneNode(true)),
        );
        this.ensureMarpBrowser(doc);
        this.registerPreviewIframeLinkHandler();
    }

    private loadPreviewSrcdoc(html: string): Promise<void> {
        const iframe = this.previewIframeEl;
        if (!iframe) {
            return Promise.resolve();
        }

        return new Promise<void>((resolve, reject) => {
            const onLoad = () => {
                iframe.removeEventListener('error', onError);
                this.registerPreviewIframeZoomGesture();
                this.registerPreviewIframeLinkHandler();
                resolve();
            };
            const onError = () => {
                iframe.removeEventListener('load', onLoad);
                reject(new Error('Preview iframe failed to load'));
            };

            iframe.addEventListener('load', onLoad, { once: true });
            iframe.addEventListener('error', onError, { once: true });
            iframe.srcdoc = html;
        });
    }

    private commitPreviewRender(revision: number, html: string, comments: string[][]): Promise<void> {
        const commit = this.previewCommitQueue.catch(() => undefined).then(async () => {
            if (revision !== this.displaySlidesRevision) return;
            await this.measurePreviewStepAsync('renderPreviewDocument', () => this.renderPreviewDocument(html));
            if (revision !== this.displaySlidesRevision) return;
            this.measurePreviewStep('applyPreviewZoom', () => this.applyPreviewZoom());
            if (revision !== this.displaySlidesRevision) return;
            this.initializePreviewState(comments);
        });
        this.previewCommitQueue = commit.catch(() => undefined);
        return commit;
    }

    private syncPreviewIframeSize(effectiveZoom: number): void {
        const iframe = this.previewIframeEl;
        const marpRoot = this.getPreviewDocument()?.getElementById('__marp-vscode');
        if (!iframe || !marpRoot) {
            return;
        }

        const unzoomedWidth = this.previewMaxSlideWidth > 0
            ? this.previewMaxSlideWidth
            : marpRoot.scrollWidth;
        iframe.style.width = `${Math.ceil(unzoomedWidth * effectiveZoom)}px`;
        iframe.style.height = `${Math.ceil(marpRoot.scrollHeight * effectiveZoom)}px`;
    }

    private updatePreviewSlideLayout(): void {
        this.previewSlideEls = [];
        this.previewMaxSlideWidth = 0;

        const previewDocument = this.getPreviewDocument();
        if (!previewDocument) {
            return;
        }

        this.previewSlideEls = Array.from(
            previewDocument.querySelectorAll<HTMLElement>('[data-marp-vscode-slide-wrapper]'),
        );
        this.previewSlideEls.forEach((wrapper) => {
            const viewBox = wrapper.querySelector('svg')?.getAttribute('viewBox');
            const dimensions = viewBox?.trim().split(/\s+/).map(Number);
            if (
                dimensions?.length === 4
                && Number.isFinite(dimensions[2])
                && Number.isFinite(dimensions[3])
                && dimensions[2] > 0
                && dimensions[3] > 0
            ) {
                wrapper.style.width = `${dimensions[2]}px`;
                wrapper.style.height = `${dimensions[3]}px`;
                this.previewMaxSlideWidth = Math.max(this.previewMaxSlideWidth, dimensions[2]);
            }
        });
    }

    private initializePreviewState(comments: string[][]): void {
        this.activeSlideIndex = Math.min(this.activeSlideIndex, Math.max(0, this.previewSlideEls.length - 1));
        this.fragmentTotals = this.previewSlideEls.map((wrapper) => {
            const values = Array.from(wrapper.querySelectorAll<HTMLElement>('[data-marpit-fragment]'))
                .map((fragment) => Number(fragment.dataset.marpitFragment))
                .filter((value) => Number.isFinite(value) && value > 0);
            return values.length === 0 ? 0 : Math.max(...values);
        });
        // Fragments start fully revealed so the preview matches the exported
        // deck; use "Reset preview fragments" to rewind before stepping.
        this.fragmentRevealCounts = this.fragmentTotals.map((total) => total);
        this.presenterComments = this.previewSlideEls.map((_, index) => comments[index] ?? []);
        this.applyPreviewState();
    }

    private applyPreviewState(): void {
        this.previewSlideEls.forEach((wrapper, slideIndex) => {
            const revealCount = this.fragmentRevealCounts[slideIndex] ?? 0;
            wrapper.querySelectorAll<HTMLElement>('[data-marpit-fragment]').forEach((fragment) => {
                const revealed = Number(fragment.dataset.marpitFragment) <= revealCount;
                fragment.dataset.marpExtendedRevealed = String(revealed);
                fragment.setAttribute('aria-hidden', String(!revealed));
            });
        });
        this.notesToggleButtonEl?.setAttribute('aria-expanded', String(this.presenterNotesVisible));
        this.notesToggleButtonEl?.setAttribute('aria-pressed', String(this.presenterNotesVisible));
        if (this.presenterNotesEl) {
            this.presenterNotesEl.hidden = !this.presenterNotesVisible;
            this.applyPresenterNotesHeight();
            const slideNumber = this.activeSlideIndex + 1;
            this.presenterNotesEl.setAttribute('aria-label', `Presenter notes, slide ${slideNumber}`);
            const notesBody = this.presenterNotesBodyEl ?? this.presenterNotesEl;
            notesBody.replaceChildren();
            notesBody.createDiv({
                cls: 'marp-extended-presenter-notes-heading',
                text: `Slide ${slideNumber}`,
            });
            const comments = this.presenterComments[this.activeSlideIndex] ?? [];
            if (comments.length === 0) {
                notesBody.createDiv({ text: 'No presenter notes for this slide.' });
            } else {
                const list = notesBody.createEl('ul');
                comments.forEach((comment) => {
                    list.createEl('li', { text: comment });
                });
            }
        }
    }

    private presenterNotesHeightBounds(): { min: number; max: number } {
        const rootHeight = this.contentEl.clientHeight;
        const min = 96;
        const max = Math.max(min, Math.floor(rootHeight * 2 / 3));
        return { min, max };
    }

    private applyPresenterNotesHeight(): void {
        const notes = this.presenterNotesEl;
        if (!notes) {
            return;
        }
        if (!this.presenterNotesVisible || this.presenterNotesHeight === undefined) {
            notes.style.removeProperty('--marp-extended-presenter-notes-height');
            return;
        }
        const { min, max } = this.presenterNotesHeightBounds();
        const height = Math.min(max, Math.max(min, this.presenterNotesHeight));
        this.presenterNotesHeight = height;
        notes.style.setProperty('--marp-extended-presenter-notes-height', `${height}px`);
    }

    private registerPresenterNotesResize(): void {
        const handle = this.presenterNotesResizeEl;
        const notes = this.presenterNotesEl;
        if (!handle || !notes) {
            return;
        }

        const onPointerDown = (event: PointerEvent) => {
            if (event.button !== 0 || notes.hidden) {
                return;
            }
            event.preventDefault();
            const notesBottom = notes.getBoundingClientRect().bottom;
            handle.classList.add('is-dragging');
            if (typeof handle.setPointerCapture === 'function' && event.pointerId != null) {
                handle.setPointerCapture(event.pointerId);
            }

            const onPointerMove = (moveEvent: PointerEvent) => {
                this.presenterNotesHeight = notesBottom - moveEvent.clientY;
                this.applyPresenterNotesHeight();
            };
            const onPointerUp = () => {
                handle.classList.remove('is-dragging');
                handle.removeEventListener('pointermove', onPointerMove);
                handle.removeEventListener('pointerup', onPointerUp);
                handle.removeEventListener('pointercancel', onPointerUp);
                window.removeEventListener('pointermove', onPointerMove);
                window.removeEventListener('pointerup', onPointerUp);
            };

            handle.addEventListener('pointermove', onPointerMove);
            handle.addEventListener('pointerup', onPointerUp);
            handle.addEventListener('pointercancel', onPointerUp);
            window.addEventListener('pointermove', onPointerMove);
            window.addEventListener('pointerup', onPointerUp);
        };

        handle.addEventListener('pointerdown', onPointerDown);
        this.session.setDetach('notesResize', () => handle.removeEventListener('pointerdown', onPointerDown));
    }

    private registerPreviewScrollTracking(): void {
        const container = this.previewContainerEl;
        if (!container) return;
        const onScroll = () => {
            if (this.session.getFrame('scroll') !== undefined) return;
            this.session.setFrame('scroll', window.requestAnimationFrame(() => {
                this.session.setFrame('scroll', undefined);
                const containerTop = container.getBoundingClientRect().top;
                const iframeTop = this.previewIframeEl?.getBoundingClientRect().top ?? containerTop;
                let nearest = 0;
                let distance = Infinity;
                this.previewSlideEls.forEach((slide, index) => {
                    const nextDistance = Math.abs(iframeTop + slide.getBoundingClientRect().top - containerTop);
                    if (nextDistance < distance) { distance = nextDistance; nearest = index; }
                });
                if (this.previewSlideEls.length > 0) {
                    if (nearest !== this.activeSlideIndex) {
                        this.activeSlideIndex = nearest;
                        this.applyPreviewState();
                    }
                    if (!this.shouldIgnoreFollowerSync()) {
                        this.syncReadingViewToActiveSlide();
                    }
                }
            }));
        };
        container.addEventListener('scroll', onScroll, { passive: true });
        this.session.setDetach('scroll', () => container.removeEventListener('scroll', onScroll));
    }

    private syncReadingViewToActiveSlide(): void {
        if (!this.syncPreviewEnabled) {
            return;
        }

        const sourceView = this.sourceView;
        if (!sourceView || sourceView.file?.path !== this.file?.path) {
            return;
        }

        const markdown = sourceView.getViewData();
        const sourceLine = getPreviewSlideAlignLine(markdown, this.activeSlideIndex);
        if (sourceLine == null) {
            return;
        }

        const targetScreenY = this.getActiveSlideScreenY();
        if (targetScreenY == null) {
            return;
        }

        if (sourceView.getMode() === 'source') {
            const cm = this.getSourceEditorView(sourceView);
            if (!cm) {
                return;
            }
            const line = cm.state.doc.line(Math.min(sourceLine + 1, cm.state.doc.lines));
            const coords = cm.coordsAtPos(line.from);
            if (!coords) {
                return;
            }
            this.ignoreFollowerSync();
            alignScrollerToScreenY(cm.scrollDOM, coords.top, targetScreenY);
            return;
        }

        if (sourceView.getMode() !== 'preview') {
            return;
        }

        const container = getReadingViewScrollContainer(sourceView.previewMode.containerEl);
        this.ignoreFollowerSync();
        scrollReadingViewToSourceLine(container, sourceLine, targetScreenY);
    }

    private ignoreFollowerSync(): void {
        this.ignoreFollowerSyncUntil = performance.now() + 80;
    }

    private shouldIgnoreFollowerSync(): boolean {
        return performance.now() < this.ignoreFollowerSyncUntil;
    }

    private getActiveSlideScreenY(): number | null {
        const iframe = this.previewIframeEl;
        const slide = this.previewSlideEls[this.activeSlideIndex];
        if (!iframe || !slide) {
            return null;
        }

        return iframe.getBoundingClientRect().top + slide.getBoundingClientRect().top;
    }

    private getSourceEditorView(sourceView: MarkdownView): EditorView | null {
        const fromEditor = (sourceView.editor as { cm?: EditorView }).cm;
        if (fromEditor instanceof EditorView) {
            return fromEditor;
        }

        const editorEl = sourceView.contentEl.querySelector('.cm-editor');
        return editorEl?.instanceOf(HTMLElement) ? EditorView.findFromDOM(editorEl) : null;
    }

    private isPreviewProfilingEnabled(): boolean {
        try {
            return typeof window !== 'undefined'
                && window.localStorage?.getItem(PREVIEW_PROFILE_STORAGE_KEY) === '1'
                && typeof performance !== 'undefined';
        } catch {
            return false;
        }
    }

    private startPreviewMeasure(name: string): string | null {
        if (!this.isPreviewProfilingEnabled()) {
            return null;
        }

        const startMark = `marp-extended:preview:${name}:start:${++this.previewProfileMeasureCounter}`;
        performance.mark(startMark);
        return startMark;
    }

    private endPreviewMeasure(name: string, startMark: string | null): void {
        if (!startMark) {
            return;
        }

        const endMark = startMark.replace(':start:', ':end:');
        try {
            performance.mark(endMark);
            performance.measure(`marp-extended:preview:${name}`, startMark, endMark);
        } finally {
            performance.clearMarks(startMark);
            performance.clearMarks(endMark);
        }
    }

    private measurePreviewStep<T>(name: string, callback: () => T): T {
        const startMark = this.startPreviewMeasure(name);
        try {
            return callback();
        } finally {
            this.endPreviewMeasure(name, startMark);
        }
    }

    private async measurePreviewStepAsync<T>(name: string, callback: () => Promise<T>): Promise<T> {
        const startMark = this.startPreviewMeasure(name);
        try {
            return await callback();
        } finally {
            this.endPreviewMeasure(name, startMark);
        }
    }

    private setPreviewZoom(nextZoom: number, anchor?: { clientX: number; clientY: number }): void {
        const previousZoom = this.previewZoom;
        const previousEffectiveZoom = previousZoom * this.previewZoomFitScale;
        const normalizedZoom = clampPreviewZoom(nextZoom);
        if (normalizedZoom === previousZoom) {
            return;
        }

        let anchoredScroll: {
            container: HTMLElement;
            anchorX: number;
            anchorY: number;
            contentX: number;
            contentY: number;
        } | undefined;
        if (anchor && this.previewContainerEl) {
            const container = this.previewContainerEl;
            const rect = container.getBoundingClientRect();
            const anchorX = anchor.clientX - rect.left;
            const anchorY = anchor.clientY - rect.top;
            anchoredScroll = {
                container,
                anchorX,
                anchorY,
                contentX: container.scrollLeft + anchorX,
                contentY: container.scrollTop + anchorY,
            };
        }

        this.previewZoom = normalizedZoom;
        this.applyPreviewZoom();

        if (anchoredScroll) {
            const effectiveZoom = normalizedZoom * this.previewZoomFitScale;
            const ratio = effectiveZoom / previousEffectiveZoom;
            anchoredScroll.container.scrollLeft = anchoredScroll.contentX * ratio - anchoredScroll.anchorX;
            anchoredScroll.container.scrollTop = anchoredScroll.contentY * ratio - anchoredScroll.anchorY;
        }
    }

    private registerPreviewZoomGesture(): void {
        if (!this.previewContainerEl) {
            return;
        }

        this.registerDomEvent(this.previewContainerEl, 'wheel', (event) => {
            if (!isPreviewZoomWheel(event)) {
                return;
            }

            event.preventDefault();
            this.setPreviewZoom(zoomPreviewFromWheel(this.previewZoom, event.deltaY), event);
        }, { passive: false });
    }

    private registerPreviewIframeLinkHandler(): void {
        const doc = this.getPreviewDocument();
        if (!doc) {
            return;
        }

        const handleActivation = (event: Event) => {
            const handledLink = handlePreviewLinkActivation(event, undefined, (linkpath, newLeaf) => (
                this.openInternalPreviewLink(linkpath, newLeaf)
            ));
            if (!handledLink) {
                this.navigateToPreviewSlideSource(event);
            }
        };
        const options: AddEventListenerOptions = { capture: true };
        doc.addEventListener('click', handleActivation, options);
        doc.addEventListener('auxclick', handleActivation, options);
        this.session.setDetach('iframeLink', () => {
            doc.removeEventListener('click', handleActivation, options);
            doc.removeEventListener('auxclick', handleActivation, options);
        });
    }

    private navigateToPreviewSlideSource(event: Event): void {
        const mouseEvent = event as Partial<MouseEvent>;
        if (
            event.defaultPrevented
            || event.type !== 'click'
            || (mouseEvent.button ?? 0) !== 0
            || mouseEvent.altKey
            || mouseEvent.ctrlKey
            || mouseEvent.metaKey
            || mouseEvent.shiftKey
        ) {
            return;
        }

        let target = event.target as Node | null;
        while (target && typeof (target as Element).closest !== 'function') {
            target = target.parentNode;
        }
        const element = target as Element | null;
        if (!element || element.closest('a[href]')) {
            return;
        }

        const wrapper = element.closest<HTMLElement>('[data-marp-vscode-slide-wrapper]');
        if (!wrapper) {
            return;
        }
        const slideIndex = this.previewSlideEls.indexOf(wrapper);
        const sourceView = this.sourceView;
        if (slideIndex < 0 || !sourceView || sourceView.file?.path !== this.file?.path) {
            return;
        }

        const markdown = sourceView.getViewData();
        const selection = wrapper.ownerDocument.getSelection();
        const selectedText = selection?.anchorNode
            && selection.focusNode
            && wrapper.contains(selection.anchorNode)
            && wrapper.contains(selection.focusNode)
            ? selection.toString()
            : '';
        const sourceRange = getPreviewSourceRange(markdown, slideIndex, selectedText);
        if (sourceRange) {
            const from = sourceView.editor.offsetToPos(sourceRange.fromOffset);
            const to = sourceView.editor.offsetToPos(sourceRange.toOffset);
            this.ignoreFollowerSync();
            sourceView.editor.setSelection(from, to);
            sourceView.editor.scrollIntoView({ from, to }, true);
            sourceView.editor.focus();
            this.flashSourceSelection(sourceView, from, to);
            return;
        }

        if (this.syncPreviewEnabled) {
            return;
        }

        const line = getPreviewSlideStartLine(markdown, slideIndex);
        if (line == null) {
            return;
        }

        if (this.sourceSelectionFlashTimeout !== undefined) {
            window.clearTimeout(this.sourceSelectionFlashTimeout);
            this.sourceSelectionFlashTimeout = undefined;
        }
        const position = { line, ch: 0 };
        sourceView.editor.setCursor(position);
        sourceView.editor.scrollIntoView({ from: position, to: position }, true);
        sourceView.editor.focus();
    }

    private flashSourceSelection(
        sourceView: MarkdownView,
        from: { line: number; ch: number },
        to: { line: number; ch: number },
    ): void {
        if (this.sourceSelectionFlashTimeout !== undefined) {
            window.clearTimeout(this.sourceSelectionFlashTimeout);
        }
        this.sourceSelectionFlashTimeout = window.setTimeout(() => {
            this.sourceSelectionFlashTimeout = undefined;
            const selections = sourceView.editor.listSelections();
            const selection = selections.length === 1 ? selections[0] : undefined;
            if (
                selection?.anchor.line === from.line
                && selection.anchor.ch === from.ch
                && selection.head.line === to.line
                && selection.head.ch === to.ch
            ) {
                sourceView.editor.setCursor(to);
            }
        }, 700);
    }

    private openInternalPreviewLink(linkpath: string, newLeaf: boolean): boolean {
        const sourcePath = this.file?.path ?? '';
        // getFirstLinkpathDest expects a plain linkpath: strip any #heading or
        // #^block subpath before the existence check, then hand the full
        // linktext to openLinkText so heading/block navigation still works.
        const target = this.app.metadataCache.getFirstLinkpathDest(parseLinktext(linkpath).path, sourcePath);
        if (!target) {
            new Notice(`Marp preview: note not found for [[${linkpath}]]`, 5000);
            return false;
        }

        void this.app.workspace.openLinkText(linkpath, sourcePath, newLeaf);
        return true;
    }

    private registerPreviewIframeZoomGesture(): void {
        const iframe = this.previewIframeEl;
        const contentWindow = iframe?.contentWindow;
        if (!iframe || !contentWindow) {
            return;
        }

        const handleWheel = (event: WheelEvent) => {
            if (!isPreviewZoomWheel(event)) {
                return;
            }

            event.preventDefault();
            const rect = iframe.getBoundingClientRect();
            this.setPreviewZoom(
                zoomPreviewFromWheel(this.previewZoom, event.deltaY),
                { clientX: rect.left + event.clientX, clientY: rect.top + event.clientY },
            );
        };
        const options: AddEventListenerOptions = { passive: false };
        contentWindow.addEventListener('wheel', handleWheel, options);
        this.session.setDetach('iframeZoom', () => {
            contentWindow.removeEventListener('wheel', handleWheel, options);
        });
    }

    private registerPreviewZoomResizeObserver(): void {
        if (!this.previewContainerEl || typeof ResizeObserver === 'undefined') {
            return;
        }

        const observer = new ResizeObserver(() => {
            this.schedulePreviewZoomApply();
        });
        observer.observe(this.previewContainerEl);
        this.session.setObserver(observer);
    }

    addActions() {
        this.addAction('code-glyph', 'Export as HTML', () => {
            void this.exportFile('html');
        });

        this.addAction('slides-marp-export-pdf', 'Export as PDF', () => {
            void this.exportFile('pdf');
        });

        this.addAction('slides-marp-export-pptx', 'Export as PPTX', () => {
            void this.exportFile('pptx');
        });

        this.addAction('slides-marp-slide-present', 'Preview slides', () => {
            void this.exportFile('preview');
        });
      }

    private async exportFile(type: string) {
        const file = this.file ?? this.app.workspace.getActiveFile();
        const sourceView = this.sourceView;
        const markdown = sourceView && sourceView.file?.path === file?.path ? sourceView.getViewData() : undefined;
        await exportWithNotice(this.settings, this.app, type, file, this.pluginDir, markdown);
    }
    
    async displaySlides(view : MarkdownView, markdownOverride?: string) {
        const sourceFile = view.file;
        if (!sourceFile) {
            return;
        }

        const displayRevision = ++this.displaySlidesRevision;
        const displayStartMark = this.startPreviewMeasure('displaySlides');
        const markdownText = markdownOverride ?? view.getViewData();
        this.file = sourceFile;
        this.sourceView = view;
        try {
            const filePath = new FilePath(this.settings);
            const previewBaseUrl = filePath.getPreviewBaseUrl(sourceFile);
            const themeCss = await this.measurePreviewStepAsync('loadThemeCss', () => this.getThemeCss());
            if (displayRevision !== this.displaySlidesRevision) {
                return;
            }
            const marp = this.getMarpEngine(themeCss);
            const preparationContext = await this.measurePreviewStepAsync('loadMermaidThemeCss', () => (
                loadMarpPreparationContext(this.app, sourceFile, markdownText)
            ));
            if (displayRevision !== this.displaySlidesRevision) {
                return;
            }

            const preparedDeck = await this.measurePreviewStepAsync('compileMarkdownForMarp', () => (
                prepareMarpDeck(markdownText, sourceFile, this.app, filePath, preparationContext, {
                    mode: 'preview',
                    mermaidAutoFit: this.settings.MERMAID_AUTO_FIT,
                })
            ));
            if (displayRevision !== this.displaySlidesRevision) {
                return;
            }

            this.previewSlideEls = [];
            this.previewMaxSlideWidth = 0;

            const rendered = this.measurePreviewStep('marp.render', () => marp.render(preparedDeck.markdown));
            if (displayRevision !== this.displaySlidesRevision) {
                return;
            }
            let html = rendered.html;
            const css = await this.measurePreviewStepAsync('rewriteThemeAssets', () => (
                this.themeAssetCache.rewriteRemoteAssets(rendered.css)
            ));
            if (displayRevision !== this.displaySlidesRevision) {
                return;
            }

            html = this.measurePreviewStep('rewriteBackgroundUrls', () => (
                html.replace(/(?!background-image:url\(&quot;http)background-image:url\(&quot;/g, `background-image:url(&quot;${previewBaseUrl}`)
            ));

            const htmlFile = `<!DOCTYPE html>
<html>
<head>
<base href="${previewBaseUrl}">
<style id="__marp-vscode-style">${css}\n${serializeMarpDeckStyles(preparedDeck.styles, 'preview')}</style>
<style id="__marp-extended-preview-style">${PREVIEW_IFRAME_STYLE}</style>
</head>
<body>${html}</body>
</html>`;

            await this.commitPreviewRender(displayRevision, htmlFile, rendered.comments ?? []);
        } finally {
            this.endPreviewMeasure('displaySlides', displayStartMark);
        }
	}
}
