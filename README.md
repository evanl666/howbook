# HowBook

**See how it works.** Ask how something works and get a diagram that plays step by step: every request, reply and hand-off moves across the screen with a line of explanation. Ask for more and you get a whole book of them, one you can question line by line.

[中文说明](#中文)

![A Flow playing: how ChatGPT streams its answer, token by token](docs/flow-demo.gif)

You asked an AI how OAuth works. It gave you nine paragraphs and the words "authorization code" fourteen times. You still don't know who sends what to whom. HowBook draws it: the browser, Google, your server, and the code going from one to the next, one arrow at a time, with a pause on each so you can read why.

```bash
npm i -g github:evanl666/howbook             # npm package coming soon: npx howbook
howbook                                      # open the app
howbook flow "how does a DNS lookup work"
howbook "how does a database index make queries fast"
```

Uses the Claude Code or Codex CLI you are already signed in to, or an API key. Everything stays on your machine. Six finished examples open with no model at all: *URL to pixels*, *ChatGPT streaming*, *Sign in with Google*, *TLS 1.3*, *git push*, and a 3-chapter book on how an LLM answers.

## What you get

### Flow: one diagram that plays

- **Steps that move.** A packet travels from actor to actor; the narration says what it carries and why. Space to play, ← → to step, `1.5×` when you are in a hurry.
- **What if.** Diagrams have branches: *wrong password*, *cache miss*, *token expired*. Pick one and it replays from the fork.
- **Predict mode.** Press `P` and the diagram stops before each hop: you click who gets the message next. It keeps score. It is the fastest way to find out you did not actually get it.
- **Share as a GIF or one HTML file.** The GIF drops into a README, a Slack thread or a tweet; the HTML file plays offline, no install.
- **Bring your own diagram.** Paste Mermaid (`sequenceDiagram` or `flowchart`) and it plays, no AI needed. Press *Explain each step with AI* to get the narration.
- **Replay a real request.** Drop a HAR file from your browser's DevTools, or an OpenTelemetry / Jaeger trace, and watch what your app really did, call by call, with timings. No AI needed.
- **Change it in words.** *"Add what happens when the token has expired."*

### Book: a whole topic, explained

- **From anything.** A topic (it researches the web and cites sources), your own notes or an article you paste, or a code repository (it reads the code and its git history, and links each diagram step to the real lines).
- **Written for you.** Pick beginner, some background or expert, and say what you already know.
- **Diagrams everywhere.** Each chapter has playable scenes, plus key ideas, real code, and a short quiz.
- **Ask about any line.** Select a sentence, press *Ask*. Or use the quick buttons: *Simpler*, *Example*, *Draw it*, *Go deeper*, *Why?* Answers can come with their own diagram, and you can keep following up. A good answer can go *into the book*, right where you were stuck.
- **Notes that stay.** Highlight, write notes in the margin, mark parts to read later. If the book is rewritten under a note, the note tells you.
- **Cards that come back.** Turn any line into a card and the AI writes a real recall question for it ("Why is…", "What happens when…") with a short answer. *Review* asks it, then brings it back less and less often (spaced repetition) until it sticks. *Practice anyway* when nothing is due.
- **Export.** The whole book, diagrams included, as one HTML file.

<table>
<tr><td><img src="docs/flow.png" alt="A Flow in dark mode, with branches and step-by-step narration"></td><td><img src="docs/book.png" alt="A book with a question answered in the margin, including its own diagram"></td></tr>
<tr><td align="center">A Flow: branches, controls, narration</td><td align="center">A Book: ask any line, the answer can draw</td></tr>
</table>

## Install

Needs Node 20 or newer and one model:

| Provider | Setup |
|---|---|
| Claude Code CLI | `npm i -g @anthropic-ai/claude-code`, then `claude` once to sign in |
| Codex CLI | `npm i -g @openai/codex`, then `codex login` |
| Anthropic API | `export ANTHROPIC_API_KEY=…` |
| OpenAI API (or compatible) | `export OPENAI_API_KEY=…` (and `OPENAI_BASE_URL` for others) |

```bash
npx github:evanl666/howbook                       # or: npm i -g github:evanl666/howbook && howbook
```

It opens `http://localhost:4477`. The bundled examples, Mermaid diagrams and trace replays work with no model at all.

## Command line

```text
howbook                                  open the app (library)
howbook "how does OAuth PKCE work"       write a book about a topic
howbook flow "how a DNS lookup works"    one animated diagram (Flow)
howbook flow --mermaid diagram.mmd       animate a Mermaid diagram
howbook flow --trace session.har         replay a real request (HAR / OpenTelemetry / Jaeger)
howbook repo [path] ["focus"]            a book about a code repository and how it was built
howbook text notes.md ["focus"]          a book from your own text
howbook export <id> [-o file]            save a book or flow as one HTML file

--level beginner|intermediate|expert    --lang auto|English|中文|…    --length short|standard|deep
--provider claude-cli|codex-cli|anthropic|openai    --no-web    --port <n>    --no-open    --wait
```

| Variable | What it does |
|---|---|
| `HOWBOOK_HOME` | Where books and flows are kept (default `~/.howbook`) |
| `HOWBOOK_PROVIDER` | Default provider |
| `HOWBOOK_CLAUDE_MODEL`, `HOWBOOK_CODEX_MODEL`, `HOWBOOK_ANTHROPIC_MODEL`, `HOWBOOK_OPENAI_MODEL` | Model per provider |
| `HOWBOOK_CLAUDE_BIN`, `HOWBOOK_CODEX_BIN` | Path to the CLI if it is not on `PATH` |

## How it works

A book is written in two passes. First a planner researches (web, your text, or the repository and its git log) and writes an outline: chapters, the points each must make, and the scenes worth drawing. Then each chapter is written on its own, in parallel, as typed blocks: prose, scenes, key ideas, code, quizzes. Every scene is checked (actors exist, steps connect, branches fork from real steps, code references point at real lines) and repaired once if it fails. Your books, notes and questions are plain JSON files in `~/.howbook`.

A scene is a small JSON format: actors, steps (`from`, `to`, `kind`, `label`, `narration`, optional payload and code refs), and branches that fork and rejoin. Mermaid and traces are converted into the same format, so everything plays, exports and shares the same way.

## Develop

```bash
npm install
npm run dev        # API on :4478 with reload, web app on Vite
npm test
npm run build      # web app, single-file viewer, CLI
```

MIT license. Icons from [Lucide](https://lucide.dev) (ISC).

---

<a id="中文"></a>

# HowBook（中文）

**看懂它是怎么运作的。** 问一个"X 是怎么工作的"，HowBook 给你一张会动的图：每一个请求、回复、交接都在屏幕上一步一步走过去，每一步配一句解释。想深入，就生成一整本书，书里每一句都可以追问。

你问 AI OAuth 是怎么回事，它回了九段话，"授权码"出现了十四次，你还是不知道到底谁把什么发给了谁。HowBook 把它画出来：浏览器、Google、你的服务器，授权码从哪儿到哪儿，一次一个箭头，每一步停一下，让你看清为什么。

```bash
npm i -g github:evanl666/howbook             # npm 包即将发布：npx howbook
howbook                                      # 打开应用
howbook flow "DNS 查询是怎么工作的"
howbook "数据库索引为什么能让查询变快"
```

自带 6 个示例，不需要模型就能打开：从输入网址到页面显示、ChatGPT 如何逐字输出、用 Google 登录、TLS 1.3 握手、git push，以及一本 3 章的"大模型如何回答你"。

用你已经登录的 Claude Code 或 Codex CLI，或者 API key。所有内容都存在你自己的电脑上。

## 功能

**Flow：一张会播放的图**
- 一步一步动起来：数据包在角色之间移动，旁白讲它带了什么、为什么。空格播放，← → 单步。
- What if 分支：*密码错误*、*缓存未命中*、*token 过期*，点一下从分叉处重播。
- 预测模式：按 `P`，每一跳之前暂停，让你点下一个收到消息的是谁，并记分。最快发现自己"其实没懂"。
- 导出 GIF 或单个 HTML 文件：GIF 能直接放进 README、群聊、推特；HTML 离线可播放。
- 粘贴 Mermaid 直接播放，不需要 AI；点 *Explain each step with AI* 补上讲解。
- 回放真实请求：拖进浏览器 DevTools 导出的 HAR，或 OpenTelemetry / Jaeger trace，按真实时间一步步看你的应用到底做了什么。
- 用一句话修改："加上 token 过期时会发生什么"。

**Book：把一个主题讲透**
- 输入可以是：一个主题（自动上网研究并标注来源）、你自己的笔记或文章、一个代码仓库（读代码和 git 历史，图里每一步都能跳到真实代码行）。
- 按你的水平写：入门 / 有基础 / 专家，并可以说明你已经懂什么。
- 每章都有可播放的图、要点、真实代码和小测验。
- 选中任意一句点 *Ask* 追问，或用快捷按钮：*更简单*、*举个例子*、*画出来*、*再深入*、*为什么*。回答也可以带图，可以继续追问；好的回答可以一键*加进书里*。
- 高亮、页边笔记、"稍后再读"标记；书被改写后，相关笔记会提示你。
- 任何一句都能变成复习卡片：AI 会为它写一个真正的回忆题（"为什么……""当……时会发生什么"）和简短答案，按间隔重复回来考你；没有到期的卡片时也可以 *Practice anyway* 提前练。
- 整本书（含所有动图）导出为一个 HTML 文件。

## 安装

需要 Node 20+，以及一个模型（Claude Code CLI、Codex CLI、Anthropic API 或 OpenAI API，任选其一）。

```bash
npx github:evanl666/howbook
```

打开 `http://localhost:4477`。自带示例、Mermaid 和 trace 回放不需要任何模型。

MIT 许可。
