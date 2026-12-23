/**
 * Interactive image crop, rotate, and flip modal for noteImage blocks.
 * Renders the edited result onto a canvas, saves it into `note-media/`, and hands the new path back.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { FlipHorizontal2, FlipVertical2, RotateCw, RotateCcw, X } from "lucide-react";
import { resolveMediaSrc, saveMediaFile } from "./media";
import { cx } from "../../components/ui";
import s from "./editor.module.css";

interface Rect { x: number; y: number; w: number; h: number }
type Handle = "move" | "nw" | "ne" | "sw" | "se";

const RATIOS: { label: string; value: number | null }[] = [
  { label: "Free", value: null },
  { label: "1:1", value: 1 },
  { label: "16:9", value: 16 / 9 },
  { label: "4:3", value: 4 / 3 },
  { label: "3:2", value: 3 / 2 },
];

const FULL: Rect = { x: 0, y: 0, w: 1, h: 1 };
const MIN_FRAC = 0.06;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function fitRatio(imgW: number, imgH: number, ratio: number): Rect {
  const imgAspect = imgW / imgH;
  if (imgAspect > ratio) {
    const w = ratio / imgAspect;
    return { x: (1 - w) / 2, y: 0, w, h: 1 };
  }
  const h = imgAspect / ratio;
  return { x: 0, y: (1 - h) / 2, w: 1, h };
}

export function ImageCropModal({ src, onApply, onClose }: {
  src: string;
  onApply: (newPath: string) => void;
  onClose: () => void;
}) {
  const [imgEl, setImgEl] = useState<HTMLImageElement | null>(null);
  const [loadErr, setLoadErr] = useState("");
  const [rotation, setRotation] = useState(0); // 0 | 90 | 180 | 270
  const [flipX, setFlipX] = useState(false);
  const [flipY, setFlipY] = useState(false);
  const [ratio, setRatio] = useState<number | null>(null);
  const [crop, setCrop] = useState<Rect>(FULL);
  const [saving, setSaving] = useState(false);
  const [saveErr, setSaveErr] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");

  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    handle: Handle;
    startX: number;
    startY: number;
    startRect: Rect;
    boxW: number;
    boxH: number;
  } | null>(null);

  // Load the source image (crossOrigin anonymous so local asset:// & CORS images can export via canvas).
  useEffect(() => {
    let alive = true;
    const im = new Image();
    im.crossOrigin = "anonymous";
    im.onload = () => { if (alive) { setImgEl(im); setLoadErr(""); } };
    im.onerror = () => { if (alive) setLoadErr("Couldn't load this image for editing."); };
    im.src = resolveMediaSrc(src);
    return () => { alive = false; };
  }, [src]);

  // Dimensions of the transformed (rotated) image.
  const dims = useMemo(() => {
    if (!imgEl) return { w: 1, h: 1 };
    const swapped = rotation === 90 || rotation === 270;
    return swapped ? { w: imgEl.naturalHeight, h: imgEl.naturalWidth } : { w: imgEl.naturalWidth, h: imgEl.naturalHeight };
  }, [imgEl, rotation]);

  // Render the rotated/flipped preview onto a data URL when transform changes.
  useEffect(() => {
    if (!imgEl) return;
    const c = document.createElement("canvas");
    c.width = dims.w;
    c.height = dims.h;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.translate(dims.w / 2, dims.h / 2);
    ctx.rotate((rotation * Math.PI) / 180);
    ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.drawImage(imgEl, -imgEl.naturalWidth / 2, -imgEl.naturalHeight / 2);
    try {
      setPreviewUrl(c.toDataURL("image/png"));
    } catch {
      setSaveErr("This external image blocks editing. Save and paste it locally first.");
      setPreviewUrl(resolveMediaSrc(src));
    }
  }, [imgEl, dims.w, dims.h, rotation, flipX, flipY, src]);

  const applyRatio = (next: number | null) => {
    setRatio(next);
    if (next === null) return;
    setCrop(fitRatio(dims.w, dims.h, next));
  };

  const reset = () => {
    setRotation(0);
    setFlipX(false);
    setFlipY(false);
    setRatio(null);
    setCrop(FULL);
    setSaveErr("");
  };

  const rotateBy = (deg: number) => {
    const nextRot = (rotation + deg + 360) % 360;
    setRotation(nextRot);
    setCrop(FULL);
    if (ratio !== null) {
      const nextW = nextRot === 90 || nextRot === 270 ? imgEl?.naturalHeight ?? 1 : imgEl?.naturalWidth ?? 1;
      const nextH = nextRot === 90 || nextRot === 270 ? imgEl?.naturalWidth ?? 1 : imgEl?.naturalHeight ?? 1;
      setCrop(fitRatio(nextW, nextH, ratio));
    }
  };

  const beginDrag = (handle: Handle) => (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0 || !stageRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const box = stageRef.current.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { handle, startX: e.clientX, startY: e.clientY, startRect: crop, boxW: box.width, boxH: box.height };
  };

  const onMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = (e.clientX - d.startX) / d.boxW;
    const dy = (e.clientY - d.startY) / d.boxH;
    const r = d.startRect;

    if (d.handle === "move") {
      setCrop({
        x: clamp(r.x + dx, 0, 1 - r.w),
        y: clamp(r.y + dy, 0, 1 - r.h),
        w: r.w,
        h: r.h,
      });
      return;
    }

    let left = r.x;
    let top = r.y;
    let right = r.x + r.w;
    let bottom = r.y + r.h;

    if (d.handle === "nw" || d.handle === "sw") left = clamp(r.x + dx, 0, right - MIN_FRAC);
    if (d.handle === "ne" || d.handle === "se") right = clamp(r.x + r.w + dx, left + MIN_FRAC, 1);
    if (d.handle === "nw" || d.handle === "ne") top = clamp(r.y + dy, 0, bottom - MIN_FRAC);
    if (d.handle === "sw" || d.handle === "se") bottom = clamp(r.y + r.h + dy, top + MIN_FRAC, 1);

    let w = right - left;
    let h = bottom - top;

    if (ratio !== null) {
      // ratio = (w * dims.w) / (h * dims.h) => h = w * (dims.w / dims.h) / ratio
      const factor = (dims.w / dims.h) / ratio;
      const targetH = w * factor;
      if (targetH <= (d.handle === "nw" || d.handle === "ne" ? bottom : 1 - top)) {
        h = targetH;
      } else {
        h = d.handle === "nw" || d.handle === "ne" ? bottom : 1 - top;
        w = h / factor;
      }
      if (d.handle === "nw" || d.handle === "sw") left = right - w;
      if (d.handle === "nw" || d.handle === "ne") top = bottom - h;
    }

    setCrop({
      x: clamp(left, 0, 1 - MIN_FRAC),
      y: clamp(top, 0, 1 - MIN_FRAC),
      w: clamp(w, MIN_FRAC, 1),
      h: clamp(h, MIN_FRAC, 1),
    });
  };

  const endDrag = () => { dragRef.current = null; };

  const apply = useCallback(async () => {
    if (!imgEl || saving) return;
    const isUnchanged = rotation === 0 && !flipX && !flipY && crop.x === 0 && crop.y === 0 && crop.w === 1 && crop.h === 1;
    if (isUnchanged) { onClose(); return; }

    setSaving(true);
    setSaveErr("");
    try {
      const full = document.createElement("canvas");
      full.width = dims.w;
      full.height = dims.h;
      const fctx = full.getContext("2d");
      if (!fctx) throw new Error("Canvas unavailable.");
      fctx.translate(dims.w / 2, dims.h / 2);
      fctx.rotate((rotation * Math.PI) / 180);
      fctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
      fctx.drawImage(imgEl, -imgEl.naturalWidth / 2, -imgEl.naturalHeight / 2);

      const sx = Math.round(crop.x * dims.w);
      const sy = Math.round(crop.y * dims.h);
      const sw = Math.max(1, Math.round(crop.w * dims.w));
      const sh = Math.max(1, Math.round(crop.h * dims.h));

      const out = document.createElement("canvas");
      out.width = sw;
      out.height = sh;
      const octx = out.getContext("2d");
      if (!octx) throw new Error("Canvas unavailable.");
      octx.drawImage(full, sx, sy, sw, sh, 0, 0, sw, sh);

      const blob = await new Promise<Blob>((resolve, reject) => {
        try {
          out.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't export cropped image."))), "image/png");
        } catch {
          reject(new Error("This external image blocks editing. Save and paste it locally first."));
        }
      });

      const file = new File([blob], "cropped-image.png", { type: "image/png" });
      const saved = await saveMediaFile(file);
      onApply(saved.path);
    } catch (err) {
      setSaveErr(err instanceof Error ? err.message : String(err));
      setSaving(false);
    }
  }, [imgEl, saving, rotation, flipX, flipY, crop, dims.w, dims.h, onApply, onClose]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); onClose(); }
      else if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void apply(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [apply, onClose]);

  const outW = Math.max(1, Math.round(crop.w * dims.w));
  const outH = Math.max(1, Math.round(crop.h * dims.h));

  return createPortal(
    <div className={s.cropBackdrop} role="dialog" aria-modal="true" aria-label="Edit image" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={s.cropModal}>
        <div className={s.cropHead}>
          <span className={s.cropTitle}>Edit image</span>
          <span className={s.cropDims}>{imgEl ? `${outW} × ${outH}` : ""}</span>
          <button type="button" className={s.cropClose} onClick={onClose} aria-label="Close">
            <X size={16} />
          </button>
        </div>

        <div className={s.cropCanvasArea}>
          {loadErr ? (
            <div className={s.cropMsg}>{loadErr}</div>
          ) : !previewUrl ? (
            <div className={s.cropMsg}>Loading…</div>
          ) : (
            <div ref={stageRef} className={s.cropStage} onPointerMove={onMove} onPointerUp={endDrag} onPointerCancel={endDrag}>
              <img src={previewUrl} alt="" className={s.cropImg} draggable={false} />
              <div
                className={s.cropBox}
                style={{
                  left: `${crop.x * 100}%`,
                  top: `${crop.y * 100}%`,
                  width: `${crop.w * 100}%`,
                  height: `${crop.h * 100}%`,
                }}
                onPointerDown={beginDrag("move")}
              >
                <span className={cx(s.cropHandle, s.cropNW)} onPointerDown={beginDrag("nw")} />
                <span className={cx(s.cropHandle, s.cropNE)} onPointerDown={beginDrag("ne")} />
                <span className={cx(s.cropHandle, s.cropSW)} onPointerDown={beginDrag("sw")} />
                <span className={cx(s.cropHandle, s.cropSE)} onPointerDown={beginDrag("se")} />
              </div>
            </div>
          )}
        </div>

        {saveErr && <div className={s.cropErr}>{saveErr}</div>}

        <div className={s.cropBar}>
          <div className={s.cropGroup}>
            {RATIOS.map((r) => (
              <button
                key={r.label}
                type="button"
                className={cx(s.cropChip, ratio === r.value && s.cropChipOn)}
                onClick={() => applyRatio(r.value)}
              >
                {r.label}
              </button>
            ))}
          </div>

          <div className={s.cropGroup}>
            <button type="button" className={s.cropIconBtn} title="Rotate 90° left" aria-label="Rotate left" onClick={() => rotateBy(-90)}>
              <RotateCcw size={15} />
            </button>
            <button type="button" className={s.cropIconBtn} title="Rotate 90° right" aria-label="Rotate right" onClick={() => rotateBy(90)}>
              <RotateCw size={15} />
            </button>
            <button type="button" className={cx(s.cropIconBtn, flipX && s.cropChipOn)} title="Flip horizontal" aria-label="Flip horizontal" onClick={() => setFlipX((v) => !v)}>
              <FlipHorizontal2 size={15} />
            </button>
            <button type="button" className={cx(s.cropIconBtn, flipY && s.cropChipOn)} title="Flip vertical" aria-label="Flip vertical" onClick={() => setFlipY((v) => !v)}>
              <FlipVertical2 size={15} />
            </button>
            <button type="button" className={s.cropChip} onClick={reset}>Reset</button>
          </div>

          <div className={s.cropActions}>
            <button type="button" className={s.cropCancel} onClick={onClose}>Cancel</button>
            <button type="button" className={s.linkBtn} disabled={saving || !imgEl} onClick={() => void apply()}>
              {saving ? "Saving…" : "Apply"}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
