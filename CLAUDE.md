# Noir: agent rules

Each rule below is paired with whatever enforces it. Where nothing does, the rule is a judgment call: read it before you touch the area it covers.

| Rule | Enforced by |
|---|---|
| A screen that is fading out shows no scrollbars. WebView2 paints native scrollbars at full opacity even inside a fading layer, so they flash. | `[data-screen-exiting]` in `src/styles/global.css`, set by `ScreenLayer` in `src/App.tsx`. This covers every screen automatically, so don't add per-page fixes. |
| The Todos page shows no scrollbars. Scrolling with the wheel, trackpad or keyboard still works. | `.page *` in `src/features/todos/TodosPage.module.css`. |
| Don't scale whole screens or panels during transitions. Use opacity plus a small translate, because scaling makes text and layout shimmer. | Nothing. Review `ScreenLayer` in `src/App.tsx` and any new page-level motion. |
| Layout animations (`layout`, `layoutId`) start only after a view has settled, not while it mounts. | The `SETTLE_MS` gate in `src/features/todos/dnd.tsx` (`CardMotion`). New animated lists should reuse it. |
| For a visual bug the user recorded, find the exact frame and element before you change code. Extract the frames with OpenCV into the scratchpad and diff the region around the bug. | Nothing. This is a judgment call: two fixes shipped against the wrong element because the frames weren't checked first. |
| Caret math uses computed `border*Width`, never `clientLeft`/`clientTop`. WebView2 reports an `<input>`'s `clientLeft` as border + padding. | `measure()` in `src/components/caret/inputCaret.ts`, the only caret-measuring code. |
| Never commit `.env.local` or `*.key`. They hold the Google secret and the updater signing key. | `.gitignore` |
