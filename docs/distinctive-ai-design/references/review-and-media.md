# Independent Review and Media Use

## Critic prompt

Send the following prompt to a fresh review context together with the current round's screenshots, a brief description of the users and their task, and the aesthetic brief. Keep the evaluation dimensions consistent across rounds. Do not include earlier critiques or a target score.

> Judge visual quality from the screenshots. First summarize the aesthetic the design is trying to express, then imagine how an excellent design team would execute that direction. Evaluate the overall composition, information hierarchy, typography, color, spacing, image integration, and consistency of details, as well as whether the primary task is clear. Identify purposeless decoration, mechanically repetitive layouts, and choices that weaken the design's identity. Report at most three issues with the greatest impact. For each, include its location in the screenshot, the specific problem, its effect on the user or visual result, and an actionable adjustment. Finally, give an overall score from 0 to 10 for how fully realized the design is, with a brief explanation. Suggestions may be bold, but must preserve the product's purpose and the specified direction. Mark interactions, performance, and accessibility behavior that screenshots cannot establish as unverified.

Professional designs or concept images may serve as a quality baseline. Compare how fully realized the designs are, rather than copying their styles. Use scores to observe improvement, rather than as an objective measurement of quality.

## When to use generated media

- **Images:** When a clear subject, scene, or material supports the core message, specify the subject, lighting, materials, space within the composition, palette, and output background. Evaluate the asset in the page, rather than only in isolation.
- **Looping video:** Suitable for natural motion that is difficult to express in code. Plan the loop seam, a fixed camera, background separation, and placement on the page. Chroma keying may work for simple backgrounds; complex edges require an available background-separation tool. Verify the actual tool output rather than assuming an alpha channel exists.
- **Refraction and similar effects:** If the appearance depends on the page background, render against the target background color before separating the background. Recheck integration when the background changes.
- **Continuous transitions:** Use the last frame of the previous clip as the starting point for the next to reduce jumps in the subject and camera. For scroll-driven playback, check frame seeking, loading, boundaries, and scrolling in both directions. Do not describe prerendered motion as a real-time physics simulation.
- **Generate media only when the task needs it.** Consider asset size, loading time, playback support, reduced motion, and static fallbacks. When tools or budget do not permit generation, retain a static version that supports the primary task and explain the limitation.

The media ideas come from the publicly accessible article text linked in SKILL.md. Runtime verification and fallback requirements are operational adaptations. Use current tool information for models, service pricing, and capabilities, rather than carrying forward version claims from the article's examples.
