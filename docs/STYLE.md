# tome style: match the main web repo (danishseal/tome)

Owner, 2026-11-10: tome's web app and extension must match the main web repo completely. A local copy
for reference lives outside this repo (clone `danishseal/tome`; chat app at `/`, landing at `/landing`).
Values below were read from its `app/styles/theme.css`, `tokens.css`, `globals.css` and the chat
components. Light theme is the default (`<html class="light">`).

## Foundations
- Font: BDO Grotesk variable 300-900 (`public/fonts/bdo-grotesk.woff2`; ascent-override 97%, descent-override 24%;
  fallback Arial size-adjust 106.49%). DM Mono 500 is loaded there but used by no chat element; numbers use the
  sans with tabular-nums. This replaces Geist for tome.
- html 16px, line-height 1.25, antialiased. Body 400, #141414.
- Type: display 32/40 550 -0.01em; numbers-large 24/32 500; title-large 20/24 500; title-medium 18/24 500;
  body-medium 15/20 450; body-small 14/18 450 (emphasized 550); button 14/16 500; caption-medium 13/16 450;
  caption-small 11/14 500.
- Colour (light / dark): page #fcfcfc / #0e0e0e; sidebar #f7f7f7 / #141414; input, bubble, card #ededed / #212121,
  hover #e6e6e6 / #3b3b3b; tertiary #dbdbdb (hover #d1d1d1) / #3b3b3b (#4f4f4f); hover overlays rgba(20,20,20,.05 to .10);
  borders #dbdbdb, #cecece, #d6d6d6, strong #8a8a8a / #212121, #3b3b3b, #4f4f4f; text #141414, #3b3b3b, #4f4f4f /
  #f4f4f4, #d3d3d3, #8a8a8a; muted icon #8a8a8a; green text #456b09 / #b9df5c; red text #c62e42 / #f1485a;
  chart red #f1424e; primary button #141414 hover #3b3b3b pressed #4f4f4f disabled #d3d3d3; focus ring #4f4f4f.
- Data colours (light): cyan #00aa92, blue #4181ff, sky #00a1e1, purple #a568f9, periwinkle #8d82f8, pink #ed50a7,
  coral #f76046, orange #ee7b00, yellow #d39900, lime #9ca900, green #00ae63.
- Logo: isometric block mark + "tome" wordmark (all lowercase, owner 2026-12-01; weight 500), `app/components/logo.tsx`; colours back
  #fa5000, left #74aad8, right #ffbe5b, front #fff, silhouette #000. Copy the owner's SVG paths; never redraw.
- Radii: 2, 4, 6, 8, 12, 16. Shadows: composer `0 1px 2px rgba(0,0,0,.04)`; widget ring `0 0 0 2.5px #dbdbdb`; nothing else.
- Focus: inset 2px #4f4f4f, no outline. Scrollbar thin, #dbdbdb on transparent. Transition 150ms cubic-bezier(.4,0,.2,1);
  signature ease cubic-bezier(.22,1,.36,1). Spacing unit 4px. Breakpoints 640, 768.

## Frame
- Sidebar: 272px, #f7f7f7, right border 1px #dbdbdb. Logo row height 56, padding 0 12; mark 24px, wordmark height 16.
  Collapse button 32x32 radius 8, icon 20 #4f4f4f, hover rgba(20,20,20,.06).
- Nav row: height 36, radius 8, padding 0 10, gap 10, 14/18 450, #3b3b3b; hover rgba(20,20,20,.05) + #141414; active
  rgba(20,20,20,.06) + #141414. Rows 2px apart in a 12px padded column. Icons 18px.
- Section label: padding 0 10 6, 13/16 500, #4f4f4f. Account row: top border, padding 12, height 44, avatar 28px circle
  #141414, name 14px, plan 13px #4f4f4f.
- Top bar: height 56, padding 0 12; label 14px 500, secondary word #4f4f4f.
- Main: padding 0 16, max-width 720. Narrow (<768): sidebar is an overlay (z 40) over rgba(0,0,0,.2).

## Empty state
- Block sits slightly above centre. Column, centred, gap 16, padding-bottom 32. Logo 48px.
- h1 32px (26px under 768), line-height 1.25, 500, -0.02em. Sub: 15px, line-height 1.625, #4f4f4f, max-width 420.
- Composer: max-width 560 (720 when chatting), bg #ededed, radius 6, padding 4, shadow above, no border, about 88px tall.
  Textarea padding 8 12, 15px (13px under 768), line-height 1.6, placeholder #4f4f4f, grows to 200px.
  Buttons right-aligned, gap 6: 40x40, radius 2, icon 20. Send bg #141414 icon #f4f4f4, hover #3b3b3b, opacity .4 when
  empty. Secondary bg rgba(20,20,20,.06), icon #4f4f4f.
- Chips: grid 2 columns (1 under 640), gap 8, margin-top 16. Chip padding 8 12, radius 6, 13px, line-height 1.375,
  text #3b3b3b, bg #dbdbdb at 60%; hover #dbdbdb + #141414, 300ms ease-out.

## Conversation
- Thread gap 24, padding 24 0. User bubble: right, max-width 85%, #ededed, radius 12 (bottom-right 4), padding 10 16,
  15px, line-height 1.6. Assistant: grid 28px + 1fr, gap 12, logo 24px, no bubble; text 15px, line-height 1.65,
  paragraphs 12px apart.
- Status rows: gap 6, grid 20px + 1fr, 14/20 450, #4f4f4f; 16px icon (spinner while running, check when done);
  1px #dbdbdb line joins finished rows.
- Footnote under the docked composer: 13/16, #4f4f4f, centred.

## Cards
- Widget: bg #fafafa, radius 12, ring 2.5px #dbdbdb, padding 12 12 8, gap 8. Inner panels #f0f0f0 radius 8 to 12.
  Title 16/24 500. Hero number 24/32 500 -0.02em tabular. Rows: min-height 40, divided by 2px dotted #dbdbdb, label
  14/20, value 16/20 500 tabular, sub 13/16 #4f4f4f.
- Action card (their "watch" card): bg #ededed, radius 12, padding 12, gap 12, no ring; title 14px 500.
- Buttons: height 32 radius 8 padding 0 12 13px 500 (card actions); sizes xs 28, sm 40, md 56. Primary #141414 on
  #f4f4f4 text; secondary #dbdbdb, text #3b3b3b, hover #d1d1d1; ghost transparent, hover rgba(20,20,20,.1);
  outline = ghost + inset 1px #cecece; active scale .97; disabled opacity .5.
- Tag: radius 4, 500, line-height 1, background = 16% of its text colour; md 6 8 at 13px, sm 4 6 at 11px, xs 3 4 at 11px.
- Pills: radius 3, padding 3 5, 11px 600. Met: #456b09 on a 10% tint. Unmet: #4f4f4f on #d1d1d1 at 50%.
- Charts: line 1.5px; up #456b09, down #f1424e; grid #cecece at 30%; axis 11px #3b3b3b.

## Motion (theirs; use where it reflects state)
Sidebar collapse; composer moving from centre to dock (.55s signature ease); message and status-row entrances
(.4 to .5s); spinner; summary expand; logo blocks bob while working. Their entrance fades are part of the reference look.

## What defines it
Flat grey fills on near-white with no borders or shadows; mixed small radii (2, 6, 8, 12); one grotesk at in-between
weights (450, 500, 550) with -0.02em on headings; dark secondary text (#4f4f4f); colour only in the logo, tags and charts.
