# Changelog

## [0.6.0](https://github.com/maziazi-labs/sikto/compare/sikto-v0.5.0...sikto-v0.6.0) (2026-12-28)


### Features

* **web:** lead the demo with the $99 refund conflict ([#116](https://github.com/maziazi-labs/sikto/issues/116)) ([5690947](https://github.com/maziazi-labs/sikto/commit/5690947153d9d6a22b8b22b27bf8822e4d463e3d))


### Bug Fixes

* **web:** always open the Hedra campaign for keyless visitors ([#114](https://github.com/maziazi-labs/sikto/issues/114)) ([785e6d0](https://github.com/maziazi-labs/sikto/commit/785e6d09e7750419facb24673b57e2d759aed084))

## [0.5.0](https://github.com/maziazi-labs/sikto/compare/sikto-v0.4.0...sikto-v0.5.0) (2026-12-28)


### Features

* **auth:** sign approvals with the WorkOS user ([#107](https://github.com/maziazi-labs/sikto/issues/107)) ([c5c25a2](https://github.com/maziazi-labs/sikto/commit/c5c25a2141c415126900e9aea5d219329fddee40))
* **convex:** add simulated Hedra wallet conflict and safe recovery ([#89](https://github.com/maziazi-labs/sikto/issues/89)) ([ac74872](https://github.com/maziazi-labs/sikto/commit/ac748720b40c523f69cb23cc3e8c965012bd8928))
* **ui:** add design tokens, self-hosted fonts, focus ring and base controls ([#91](https://github.com/maziazi-labs/sikto/issues/91)) ([baf1d79](https://github.com/maziazi-labs/sikto/commit/baf1d797b8f24d67c0e1e31d26feea6a6ad81802))
* **ui:** add motion that shows what changed ([#102](https://github.com/maziazi-labs/sikto/issues/102)) ([3f49264](https://github.com/maziazi-labs/sikto/commit/3f492646fff1cfdd312c179f378caf99b63eb698))
* **ui:** make the conflict dialog explain itself ([#95](https://github.com/maziazi-labs/sikto/issues/95)) ([19c6cba](https://github.com/maziazi-labs/sikto/commit/19c6cbae99850b267ce454710d0fda22efe76453))
* **ui:** show each step once with diff, edit, barrier and live status ([#100](https://github.com/maziazi-labs/sikto/issues/100)) ([5711078](https://github.com/maziazi-labs/sikto/commit/57110780f43086500ed34287b391da6b8fa00647))
* **web:** add the 60-second guide strip to review ([#109](https://github.com/maziazi-labs/sikto/issues/109)) ([aaad988](https://github.com/maziazi-labs/sikto/commit/aaad988e7ba164d9203a7031712b60778d126e11))
* **web:** bring Production, Audit and Docs onto the design system ([#96](https://github.com/maziazi-labs/sikto/issues/96)) ([10cbd1a](https://github.com/maziazi-labs/sikto/commit/10cbd1a723bc0d8f46361b12c68fa56a6583dbc5))
* **web:** match the built screens to the design ([#99](https://github.com/maziazi-labs/sikto/issues/99)) ([46a955c](https://github.com/maziazi-labs/sikto/commit/46a955c15eab066055a97359b4206a8cb9015c1a))
* **web:** open the double-billing case with the Mastra agent ([#108](https://github.com/maziazi-labs/sikto/issues/108)) ([774af87](https://github.com/maziazi-labs/sikto/commit/774af873528b6de9a5df3fdeb15f5b05dc9f2a87))
* **web:** split home page into Start and Review ([#97](https://github.com/maziazi-labs/sikto/issues/97)) ([3522f0d](https://github.com/maziazi-labs/sikto/commit/3522f0d13c714e8a046e01401d956c88f843cedd))


### Bug Fixes

* **convex:** refuse to approve a recovery before its failed step is settled ([#88](https://github.com/maziazi-labs/sikto/issues/88)) ([a596269](https://github.com/maziazi-labs/sikto/commit/a5962696c1dc3dbeaf5013219384d8b0aeb6f94e))
* **release:** pass the Sentry org slug to the web build ([#101](https://github.com/maziazi-labs/sikto/issues/101)) ([217a60b](https://github.com/maziazi-labs/sikto/commit/217a60b16b408bf56d5e9ad515d1ff69e84edcf5))
* **web:** fix phone overflow, false empty inbox and missing favicon ([#87](https://github.com/maziazi-labs/sikto/issues/87)) ([706ec0d](https://github.com/maziazi-labs/sikto/commit/706ec0dda2583cf1f427494daac8b4cb1f61258e))
* **web:** move the review header, badges and barrier onto design tokens ([#104](https://github.com/maziazi-labs/sikto/issues/104)) ([9f10205](https://github.com/maziazi-labs/sikto/commit/9f1020567aa21fff94226f92fc980d5221fdb57c))

## [0.4.0](https://github.com/maziazi-labs/sikto/compare/sikto-v0.3.0...sikto-v0.4.0) (2026-12-26)


### Features

* **agent:** add Hedra LLM agent that stages every tool call into one PR ([#70](https://github.com/maziazi-labs/sikto/issues/70)) ([f77f388](https://github.com/maziazi-labs/sikto/commit/f77f388571e6504314d6eecc42fec17c270bda90))
* **mcp-proxy:** proxy the Hedra MCP server with manifest-bound staging ([#69](https://github.com/maziazi-labs/sikto/issues/69)) ([5583430](https://github.com/maziazi-labs/sikto/commit/55834306533aa3ae5ed632112b846d5bd333c687))

## [0.3.0](https://github.com/maziazi-labs/sikto/compare/sikto-v0.2.0...sikto-v0.3.0) (2026-12-26)


### Features

* **convex:** add Hedra v3 client actions with bring-your-own key ([#66](https://github.com/maziazi-labs/sikto/issues/66)) ([f641bcf](https://github.com/maziazi-labs/sikto/commit/f641bcf9ecd44a461ccc8e7f5dffd8df72ae92de))
* **convex:** execute approved Hedra steps with live status and Recovery PR ([#68](https://github.com/maziazi-labs/sikto/issues/68)) ([38bb64b](https://github.com/maziazi-labs/sikto/commit/38bb64b15b316db7e48e98c99394552475687bdf))
* **registry:** add Hedra connector manifest and campaign scenario ([#64](https://github.com/maziazi-labs/sikto/issues/64)) ([111d1e0](https://github.com/maziazi-labs/sikto/commit/111d1e0fc7cc39ec699a0a495be905510351f26b))
* **web:** add Hedra connect panel, mode badge, and Sentry key scrubbing ([#67](https://github.com/maziazi-labs/sikto/issues/67)) ([aced301](https://github.com/maziazi-labs/sikto/commit/aced30114fc302e8e41c033290fc9f78b946913b))

## [0.2.0](https://github.com/maziazi-labs/sikto/compare/sikto-v0.1.0...sikto-v0.2.0) (2026-12-26)


### Features

* **convex:** add real cross-tab production drift ([#63](https://github.com/maziazi-labs/sikto/issues/63)) ([e8d370e](https://github.com/maziazi-labs/sikto/commit/e8d370e6a898a9bedb34c555f4ee447fac4af5ea))
* **convex:** bound the public sandbox with cleanup cron and per-session limits ([#62](https://github.com/maziazi-labs/sikto/issues/62)) ([b29f76e](https://github.com/maziazi-labs/sikto/commit/b29f76e65694a1d523c4d210e84425631498aff1))


### Bug Fixes

* **web:** refresh stored semantic diff on convex inline edits ([#60](https://github.com/maziazi-labs/sikto/issues/60)) ([8e4d4b5](https://github.com/maziazi-labs/sikto/commit/8e4d4b59826f573f01c3b244dd0722d7684d80c9))

## 0.1.0 (2026-12-25)


### Features

* **agent:** add mastra withSikto middleware, billing demo agent, and sentry exporter ([#49](https://github.com/maziazi-labs/sikto/issues/49)) ([17bdc7e](https://github.com/maziazi-labs/sikto/commit/17bdc7eddb711ce2657f090fa730ee9df2d87d06))
* **auth:** integrate workos authkit middleware, callback route, and rbac guard ([#25](https://github.com/maziazi-labs/sikto/issues/25)) ([1a743b7](https://github.com/maziazi-labs/sikto/commit/1a743b7966b49e9cd114895e00d3e1517861f94a))
* **cli:** add npx sikto demo, local sse ui server, stdio mcp proxy, and sdk ([#28](https://github.com/maziazi-labs/sikto/issues/28)) ([200acc6](https://github.com/maziazi-labs/sikto/commit/200acc6c262023cbb697720f30875761fe664ec1))
* **convex:** add dual-mode auth guard, inline step editing, and cas snapshots ([#26](https://github.com/maziazi-labs/sikto/issues/26)) ([2fc2fc7](https://github.com/maziazi-labs/sikto/commit/2fc2fc7bf8dd9496373bb82f318b445bc6d0c476))
* **convex:** add recovery pr, revert pr, per-pr audit ledger, and sentry node capture ([#47](https://github.com/maziazi-labs/sikto/issues/47)) ([eabc8b2](https://github.com/maziazi-labs/sikto/commit/eabc8b273aa7314037b598759cf17a08a54c315f))
* **convex:** implement atomic approveAndLock, commit dag executor, and cas conflict ([#27](https://github.com/maziazi-labs/sikto/issues/27)) ([313ff44](https://github.com/maziazi-labs/sikto/commit/313ff443db1ddcf62309a3535453b674d82960cf))
* **core:** add kahn dag ordering, 3-tier barrier, and rfc 8785 plan hash ([#20](https://github.com/maziazi-labs/sikto/issues/20)) ([02da662](https://github.com/maziazi-labs/sikto/commit/02da6626adce1c35670add05c11b1f199fe9a9a0))
* **core:** add noble ed25519 signing, cas field hashing, and audit chain helpers ([#22](https://github.com/maziazi-labs/sikto/issues/22)) ([c4c9aeb](https://github.com/maziazi-labs/sikto/commit/c4c9aeb1d715e079402dec404cb309f1b8953cbb))
* **core:** implement cow staging overlay and symbolic handle resolver ([#19](https://github.com/maziazi-labs/sikto/issues/19)) ([1c651c6](https://github.com/maziazi-labs/sikto/commit/1c651c60fea858aa8e91d88b5eabe3d5d2badf51))
* **registry:** define connector manifests and 4 showcase connector simulators ([#24](https://github.com/maziazi-labs/sikto/issues/24)) ([2a1948e](https://github.com/maziazi-labs/sikto/commit/2a1948eab2eb4da5f7f574ef7864ab52309ee29c))
* **release:** deploy convex to production before the web app from the pipeline ([#56](https://github.com/maziazi-labs/sikto/issues/56)) ([1803a37](https://github.com/maziazi-labs/sikto/commit/1803a37c4a1247e72aa8f7a4c0c761a95ed70a59))
* **ui:** build shared react pr inbox, semantic diff, conflict, and dag components ([#21](https://github.com/maziazi-labs/sikto/issues/21)) ([e2d0791](https://github.com/maziazi-labs/sikto/commit/e2d0791b256c37aa913788d44585127a890e0232))
* **web:** build end-to-end tanstack start pr inbox with sentry instrumentation ([#30](https://github.com/maziazi-labs/sikto/issues/30)) ([8f48cda](https://github.com/maziazi-labs/sikto/commit/8f48cdaaf25a186e4f45cc4538982bcce47a0385))
* **web:** deploy the web app to cloudflare workers from the pipeline ([#55](https://github.com/maziazi-labs/sikto/issues/55)) ([09e00c9](https://github.com/maziazi-labs/sikto/commit/09e00c942b8fe48070f5ebc153eb9ff2524a64df))


### Bug Fixes

* **release:** start the first release at 0.1.0 ([#45](https://github.com/maziazi-labs/sikto/issues/45)) ([1ccfa23](https://github.com/maziazi-labs/sikto/commit/1ccfa23fc5a004a29b742d760466fd532ffa1759))
* **web:** add the previews block that wrangler preview requires ([#58](https://github.com/maziazi-labs/sikto/issues/58)) ([8136b28](https://github.com/maziazi-labs/sikto/commit/8136b28e15201749bb47e400a2d017f02c73e313))
* **web:** run conflict, recovery, and revert reviews on convex ([#53](https://github.com/maziazi-labs/sikto/issues/53)) ([4815944](https://github.com/maziazi-labs/sikto/commit/48159440e94ddf428322402f91b636b8671e42a3))
