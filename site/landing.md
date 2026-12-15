---
template: splash
hero:
  title: winvm
  tagline: Windows 11 ARM64 virtual machines on an Apple Silicon Mac, from the winvm app or the winvm command.
  actions:
    - text: Common commands
      link: /winvm/#common-commands
      variant: primary
    - text: Guides
      link: /winvm/#guides
      variant: secondary
    - text: Latest release
      link: https://github.com/stuffbucket/winvm/releases/latest
      icon: external
      variant: minimal
---

<figure class="landing-shot landing-shot--hero not-content">
  <img class="light:sl-hidden" src="/winvm/landing/screen.dark.jpg" width="1600" height="1060" alt="The winvm app on a Mac showing a running Windows 11 desktop, with Settings open to About: 8 GB of RAM on a QEMU virtual machine." fetchpriority="high">
  <img class="dark:sl-hidden" src="/winvm/landing/screen.light.jpg" width="1600" height="1060" alt="The winvm app on a Mac showing a running Windows 11 desktop, with Settings open to About: 8 GB of RAM on a QEMU virtual machine." fetchpriority="high">
  <figcaption>A running Windows 11 machine in the winvm app. The toolbar has power controls and the Terminal, Files in Windows, Saves and Use with Claude buttons.</figcaption>
</figure>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Terminal</h2>
<p>The <strong>Terminal</strong> button opens a Windows shell in a tab. <code>winvm exec</code> runs one command in Windows and prints its output on the Mac. <code>winvm terminal</code> opens a Windows shell in the current Mac terminal.</p>
<pre class="landing-code"><code>winvm exec -- git --version
winvm terminal --shell pwsh</code></pre>
<p><a href="/winvm/agent/">The in-guest agent →</a></p>
</div>
<figure class="landing-shot">
  <img class="light:sl-hidden" src="/winvm/landing/terminal.dark.jpg" width="1200" height="675" alt="A PowerShell 7 tab in winvm installing Git with winget and listing C:\work." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/terminal.light.jpg" width="1200" height="675" alt="A PowerShell 7 tab in winvm installing Git with winget and listing C:\work." loading="lazy">
</figure>
</section>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Saves</h2>
<p>A save holds the whole running machine: memory, open windows and disk. Loading a save puts the machine back exactly as it was, in a few seconds. In the app, the <strong>Saves</strong> button shows every save on a timeline.</p>
<pre class="landing-code"><code>winvm save before-install
winvm load before-install
winvm list saves</code></pre>
<p>A golden is a save taken once Windows has gone quiet, for test machines. <code>winvm golden reset</code> loads one in a median 1.3 s on an M-series Mac with a 4 vCPU, 4 GiB guest.</p>
<p><a href="/winvm/saves/">Saves and goldens →</a></p>
</div>
<figure class="landing-shot">
  <img class="light:sl-hidden" src="/winvm/landing/saves.dark.jpg" width="1600" height="1275" alt="The winvm timeline of saves: Windows desktops grouped by day, including VS Code set up, a bug repro in Notepad and a clean desktop." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/saves.light.jpg" width="1600" height="1275" alt="The winvm timeline of saves: Windows desktops grouped by day, including VS Code set up, a bug repro in Notepad and a clean desktop." loading="lazy">
</figure>
</section>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Files in Windows</h2>
<p>The <strong>Files in Windows</strong> button shows Windows' folders in a Mac window. <code>winvm files open</code> mounts Windows' home folder in Finder, or C:\ with <code>c</code>, where Mac apps open and save files directly. <code>put</code> and <code>get</code> copy a file or folder in one step.</p>
<pre class="landing-code"><code>winvm put ./build.zip 'C:\work\build.zip'
winvm get 'C:\work\test.log' ./test.log</code></pre>
<p><a href="/winvm/files/">Getting files in and out →</a></p>
</div>
<figure class="landing-shot">
  <img class="light:sl-hidden" src="/winvm/landing/files.dark.jpg" width="1400" height="851" alt="winvm's file window showing the Windows Administrator desktop folder." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/files.light.jpg" width="1400" height="851" alt="winvm's file window showing the Windows Administrator desktop folder." loading="lazy">
</figure>
</section>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Use with Claude</h2>
<p><strong>Use with Claude</strong> in the toolbar adds winvm to Claude Code or Claude Desktop. Claude then sees the Windows screen, uses the mouse and keyboard, and runs commands in Windows. <code>winvm mcp install</code> does the same from a terminal.</p>
<pre class="landing-code"><code>winvm mcp install claude-code</code></pre>
<p><a href="/winvm/cua/">Claude and the guest →</a></p>
</div>
<figure class="landing-shot">
  <img class="light:sl-hidden" src="/winvm/landing/claude.dark.jpg" width="1200" height="675" alt="winvm's Use with Claude panel with Add buttons for Claude Code and Claude Desktop." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/claude.light.jpg" width="1200" height="675" alt="winvm's Use with Claude panel with Add buttons for Claude Code and Claude Desktop." loading="lazy">
</figure>
</section>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Test pools</h2>
<p><code>winvm test --pool N</code> runs a folder of test jobs across N copies of a golden save, named <code>ci-1</code> to <code>ci-N</code>. A pool finishes no sooner than its longest job plus one reset, so copies past that point add nothing.</p>
<pre class="landing-code"><code>winvm test jobs/ --pool 3</code></pre>
<p><a href="/winvm/pool/">Running jobs in parallel →</a></p>
</div>
<figure class="landing-shot">
  <ul class="landing-stats">
    <li><strong>76 s</strong><span>six jobs, one machine</span></li>
    <li><strong>29–34 s</strong><span>the same jobs on a pool of 3</span></li>
    <li><strong>~1 s</strong><span>to copy the golden to each extra machine</span></li>
  </ul>
  <figcaption>Maximal's test jobs on an M-series Mac with 18 cores and 128 GB, 2026-10-22.</figcaption>
</figure>
</section>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Machines</h2>
<p><strong>Machine › New Machine…</strong> and <code>winvm create</code> add a machine. Each machine is a copy-on-write overlay on the Windows image, so a new one starts at a few hundred megabytes, with its own disk and saves. <code>winvm list</code> shows every machine and image.</p>
<pre class="landing-code"><code>winvm create -i scratch
winvm start -i scratch
winvm list</code></pre>
<p><a href="/winvm/setup/">Setting up →</a></p>
</div>
<figure class="landing-shot">
  <img class="light:sl-hidden" src="/winvm/landing/new-machine.dark.jpg" width="838" height="557" alt="winvm's New Windows machine dialog asking for a name." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/new-machine.light.jpg" width="838" height="557" alt="winvm's New Windows machine dialog asking for a name." loading="lazy">
</figure>
</section>

<hr class="landing-divider">
