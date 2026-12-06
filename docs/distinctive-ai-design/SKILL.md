---
name: distinctive-ai-design
description: Explore distinctive visual directions for websites, applications, or game interfaces, and improve designs through creative briefs, real screenshot reviews, and refinement by subtraction. Use for new visual concepts, redesigns, or moving beyond generic templates; routine feature changes and isolated styling fixes do not require the full workflow.
---

# Distinctive AI Design

Ground visual decisions in the product's purpose and a clear aesthetic intent. Use **Discover → Define → Deliver** according to the task's scope. When the direction is already clear, proceed directly to implementation and review.

## 1. Discover: Explore broadly, then converge

- Examine existing pages, components, brand constraints, and user-provided references. Identify the target users, their primary task, and the intended feeling. Infer what you can from existing materials; ask only for missing information that affects the direction.
- When no direction is specified, first propose roughly three brief, meaningfully different concepts. Differences should involve composition, information organization, typography, and interaction metaphors, rather than color changes alone. There is no need to implement every option first.
- Turn the details the user likes and dislikes into concrete constraints. Map inspiration from art, spaces, games, or other sources to actual functionality: explain how a metaphor helps users read, act, or understand the product.
- If ideas repeatedly fall back on familiar templates, generate a seed locally using a real random source, for example `python3 -c 'import secrets; print(secrets.token_hex(48))'`. Draw inspiration from its rhythm, grouping, contrast, or other patterns. Use the seed only for exploration; keep it out of the product and do not let it replace aesthetic judgment. If reproducibility is needed, save it with the current task's artifacts, rather than in long-term memory.
- Follow any direction the user has already specified. When autonomous progress is permitted, choose the option that best serves the product's purpose and state your assumptions. If the user asks to choose first, wait for their selection before implementing.

Condense the selected direction into an actionable brief:

> Users and primary task; intended feeling; core visual metaphor; composition and information hierarchy; colors and typography; key interactions; specific elements to avoid; minimum scope for the first version.

Express boldness through clear design choices without compromising readability, navigation, or key actions.

## 2. Define: Build a coherent design identity

- Use the existing technology stack and components. Start by implementing a representative page or key state that supports the primary task. Make colors, typography, spacing, assets, and interactions work together in service of the brief.
- When imagery can carry the narrative, showcase the product, or provide the core visual, use existing assets or available image-generation tools. Specify asset requirements that fit the composition, and check cropping, clarity, and integration with the background. Do not force decorative imagery into the design.
- Use video only when the task genuinely calls for complex physical motion or continuous transitions between states. Prefer platform capabilities for ordinary animation. Read the [review and media reference](references/review-and-media.md) when video is needed.
- Do not require a particular model brand, version, or paid service; use the capabilities currently available. Respect existing permission and cost boundaries. Keep secrets out of the product, logs, and repository.

### Drive review with real screenshots

1. Capture screenshots in the actual running environment, covering the main view and states relevant to the changes. If screenshots are unavailable, state that visual verification is incomplete; do not claim the result looks good based on code alone.
2. When an independent subagent is available and delegation is permitted for the current task, use a design critic in a fresh context. Provide only screenshots, target users and their task, the aesthetic brief, and necessary reference images. Do not provide code, implementation difficulty, historical explanations, earlier scores, or a desired score. Read the critic prompt in the reference file.
3. Without an independent agent, review the design yourself against the same dimensions and explicitly label this as self-review. Reference images establish a quality baseline, rather than a requirement to copy. When several comparable references are available, consider an anonymous ranking.
4. Initially allow at most two rounds. In each round, fix only the one to three issues with the greatest impact, then capture new screenshots. Use the same review framework to check whether those issues have improved.
5. A score of 9/10 may serve as an internal aspiration. Do not disclose the target score to the critic or treat a score as evidence of release readiness or functional acceptance. If there is no clear convergence after two rounds, report the remaining gaps and reconsider the direction or wait for user feedback. Do not chase scores indefinitely.

## 3. Deliver: Refine by subtraction and check practical use

- Examine each element: does it help users understand, act, or experience the core intent? Remove unnecessary explanations, redundant labels, decorative containers, and effects that compete for attention. Preserve necessary status feedback and action cues.
- Evaluate gradients, glows, cards, and asymmetric layouts individually; do not ban them merely because they are common. A generic feel comes from a lack of intent and hierarchy, rather than any single style.
- Use native controls when they better suit the product. Check text density, alignment, image consistency, focus, contrast, and narrow-screen behavior.
- Verify primary actions and states affected by the changes in the running environment. When using animation, verify transitions and representative frames, and provide a reduced-motion experience. Users should still be able to complete the primary task if assets fail to load.
- At handoff, briefly explain the selected direction, important removals or corrections, verification evidence, and anything that remains unverified. Report aesthetic scores separately from functional validation.

## Source and scope

Adapted from Anshu Chimala's [How to turn your AI into a world-class designer](https://www.lennysnewsletter.com/p/how-to-turn-your-ai-into-a-world). The upstream skill author read the publicly accessible text on October 7, 2026. That reading covered techniques 1–6; only the heading of technique 7 was visible, and the subscriber-only text was not inferred. This skill is an operational adaptation. The number of candidate directions, two-round review budget, verification requirements, and permission constraints are local adaptations, rather than requirements from the article.
