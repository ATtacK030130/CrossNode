# Character animation packs

Character animations are local presentation data. They never change Agent profiles, native credentials, runtime configuration, approvals, or the evidence used to derive execution state.

## Owner workflow

Settings → 角色与动画 opens the library. The member appearance editor opens the same editor scoped to that profile. Import local media, assign clips, preview small and large surfaces, save a pack, and apply its version to a scope. Imports are independent background jobs, with queryable status and cancellation. Importing or previewing never changes a live binding.

Scope precedence is an explicit profile binding, then an explicit provider binding, then the global binding, then the built-in provider character. The global target is `*`. Provider targets are `codex`, `claude`, `dsh`, and `default`. An unrecognized provider uses `default`. Clearing a binding restores inheritance and leaves display names and decorative lines intact. Legacy `appearance.character_ref` and `actions` are not automatically reactivated.

## Data and playback

- `AnimationMedia` owns validated local content, a static poster and an optional compact derivative. Imported media is copied; moving the original source does not break its reference.
- `AnimationPack` is versioned and immutable per revision. A binding pins a specific revision. Saving a shared pack does not silently update every user of its previous revision.
- `base: standalone` retains the custom character's poster for missing states. Missing approval/error/offline clips never fall back to an active working loop.
- `base: builtin` explicitly inherits missing clips from the selected built-in provider. This supports replacing a single action without replacing the rest of the character.
- `daily`, `standby`, `working`, and `milestone` are the basic editor slots. Advanced slots include the existing presence states and recorded activity phases, including SSH, MCP, CLI initialization and tool activity.
- One state can contain several media IDs. Selection is stable during the current state, not rerolled on each render. Clip settings include looping, start/end time, speed, fit, and focal position.
- Preview is isolated presentation. Milestone playback must originate from an explicit Owner judgment and must not imply that an ordinary reply has been accepted. Sources: the first 👍 on a finished reply (`conversations.feedback.set`, `target_kind: 'turn'`) celebrates on the conversation's character strip; the first 👍 on a finished collaborator call (`target_kind: 'call'`) celebrates on that collaborator's audience seat. The backend returns `celebrate: true` only for a target's first positive rating, so toggling never replays it. Celebrations wait in `lib-celebrations.ts` (2-minute expiry) until a matching animated avatar is on screen and not showing an alert.
- Offscreen/background media pauses. Reduced motion and decoding errors use the static poster. Playback is muted. Critical status changes are not delayed until the old clip finishes.
- State switches are an in-place pose change: the incoming layer (state poster, then video) fades in on top while the outgoing pose stays opaque beneath until the fade ends. Normal 300ms `--ease` with `scale` 1.012→1; alert states (approval, blocked, failed, disconnected, unknown) 180ms opacity only. No overlay effects and no blur; the layer stack is clipped once on `.character-video` (`clip-path`) so the old pose cannot bleed through the new pose's rim. The status label swaps in 220ms and an alert dot rings once. The avatar is keyed by character only; alerts never remount it.

## API

All procedures use the existing same-origin Owner RPC interface. Agent MCP credentials do not grant access to these owner settings.

| Procedure                         | Purpose                                                                                                |
| --------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `character_animations.catalogue`  | Current pack heads, required historical versions, media metadata and scope bindings; no binary content |
| `character_media.import`          | Accept an idempotent local media import job                                                            |
| `character_media.import_status`   | Read processing phase and final media/error                                                            |
| `character_media.import_cancel`   | Cancel an unfinished import                                                                            |
| `character_media.archive`         | Archive unused media with an expected content hash                                                     |
| `character_packs.save`            | Save a new pack revision using `expected_revision`                                                     |
| `character_packs.get` / `history` | Read the current or a historical pack version                                                          |
| `character_packs.archive`         | Archive a pack only after its bindings are removed                                                     |
| `character_bindings.set`          | Apply a pack revision or clear only the animation binding                                              |
| `character_bindings.resolve`      | Resolve effective profile/provider/global selection                                                    |

`GET /api/v1/character-media/{id}/{content|poster|compact}` requires the Owner Cookie. It supports byte ranges, HEAD, private ETags and content-type hardening. Media is not scoped to an open project.

Imports accept PNG, JPEG, GIF, WebP, MP4 and WebM, up to 20 MiB per source. The media processor validates actual content and decodes it before publication. Native media processing uses FFmpeg/FFprobe. Desktop host builds stage installed binaries in `dist/native/media-tools`; explicit `CROSSNODE_FFMPEG_PATH` and `CROSSNODE_FFPROBE_PATH` overrides and PATH remain available for development. No runtime network download is performed. Processing failures leave the active appearance intact.

Media BLOBs, pack revisions and bindings live in the coordinator catalogue, so the existing SQLite backup and restore includes the actual assets. Temporary processing files are not the permanent library. Imported binary bodies are excluded from frontend persisted intents and management receipts. Archive operations protect current bindings and historical pack references.

The public source of truth for parameters and metadata is `packages/teams/src/animation-contracts.ts`. The typed client and generated management API schema expose the same procedures.
