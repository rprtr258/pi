# Stack Recipes

These are starting compositions, not mandatory dependencies. Preserve an established project stack when it already works.

## Component choice order

1. Reuse the project's existing component system.
2. Use a native HTML element when it already has the right semantics.
3. Write a custom component only when the product requirement is genuinely specific.

## Visual composition

- Establish a small token set before composing pages: background, surface, border, text, muted text, accent, success, warning and danger.
- Use one main sans family and at most one mono family.
- Keep radii in the 6–12px range and shadows nearly invisible.
- Let real product screenshots, tables, forms and live data carry the page.
- Build hierarchy with spacing, type weight and borders before adding colour.
- Treat mobile as a layout change, not a desktop page squeezed narrower.

## Acceptance checks

- The page still makes sense with every decorative asset removed.
- Every chart, metric and badge answers a real user question.
- Interactive elements have keyboard, focus and disabled states.
- Real content has been tested for overflow at desktop and mobile widths.
- Static pages ship without unnecessary client JavaScript.
- Screenshots show the real product and have dimensions, useful alt text and appropriate loading priority.
