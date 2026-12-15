---
template: splash
hero:
  title: winvm
  tagline: Run Windows on a Mac so easily it's freaky.
  image:
    html: |
      <figure class="landing-window">
        <img class="light:sl-hidden" src="/winvm/landing/screen.dark.jpg" width="1600" height="1060" alt="The winvm app on a Mac showing a running Windows 11 desktop, with Settings open to About: 8 GB of RAM on a QEMU virtual machine." fetchpriority="high">
        <img class="dark:sl-hidden" src="/winvm/landing/screen.light.jpg" width="1600" height="1060" alt="The winvm app on a Mac showing a running Windows 11 desktop, with Settings open to About: 8 GB of RAM on a QEMU virtual machine." fetchpriority="high">
        <span class="landing-window__lights" aria-hidden="true"><i></i><i></i><i></i></span>
      </figure>
  actions:
    - text: Download winvm
      link: https://github.com/stuffbucket/winvm/releases/latest
      variant: primary
---


<script>
(() => {
  const button = document.querySelector(".hero .actions a[href$='/releases/latest']");
  if (!button) return;
  fetch("https://api.github.com/repos/stuffbucket/winvm/releases?per_page=30", {
    headers: { Accept: "application/vnd.github+json" },
  })
    .then((r) => (r.ok ? r.json() : []))
    .then((releases) => {
      const release = releases.find(
        (r) => !r.draft && !r.prerelease && /^v\d+\.\d+\.\d+$/.test(r.tag_name),
      );
      if (!release) return;
      const dmg = release.assets.find((a) => a.name.endsWith("-darwin-arm64.dmg"));
      button.textContent = `Download winvm ${release.tag_name.slice(1)}`;
      button.href = dmg ? dmg.browser_download_url : release.html_url;
    })
    .catch(() => {});
})();
</script>


<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Saves</h2>
<p>Trying something out shouldn't feel like a boss fight. Quick save Windows, then go for it. Install the sketchy driver, run the uninstaller, poke around the registry. If it goes badly, just go back to your save. In seconds Windows is restored to a known good state like it never happened.</p>
<pre class="landing-code"><code>winvm save before-driver
winvm load before-driver</code></pre>
<p>Forgot to save first? No problem. Once Windows sits idle for 10 minutes, winvm autosaves it for you and keeps the last three copies.</p>
<p>A save holds memory and disk, so loading one doesn't reboot Windows. The <strong>Saves</strong> button lays every save out on a timeline.</p>
<p><a href="/winvm/saves/">More about saves</a></p>
</div>
<figure class="landing-shot">
  <img class="light:sl-hidden" src="/winvm/landing/saves.dark.jpg" width="1600" height="1275" alt="The winvm timeline of saves: Windows desktops grouped by day, including VS Code set up, a bug repro in Notepad and a clean desktop." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/saves.light.jpg" width="1600" height="1275" alt="The winvm timeline of saves: Windows desktops grouped by day, including VS Code set up, a bug repro in Notepad and a clean desktop." loading="lazy">
</figure>
</section>

<section class="landing-feature landing-feature--flip not-content">
<div class="landing-feature__text">
<h2>Terminal</h2>
<p>Click <strong>Terminal</strong>, or type <code>winvm terminal</code> in any Mac terminal, and you're at a PowerShell 7 prompt inside Windows. It's the real thing, running in a Windows console. Ctrl-C stops a command, colors work, and resizing the window resizes the console.</p>
<p>There's no SSH to set up and no password to type. The shell runs as Administrator, so installers and system settings work without a prompt.</p>
<pre class="landing-code"><code>winvm terminal
winvm exec -- git --version</code></pre>
<p><code>winvm exec</code> runs one command and returns its output and exit code, so a Mac shell script can drive Windows. A round trip takes about 10 ms.</p>
<p><a href="/winvm/agent/">How the terminal reaches Windows</a></p>
</div>
<figure class="landing-shot landing-window">
  <img class="light:sl-hidden" src="/winvm/landing/terminal.dark.jpg" width="1200" height="675" alt="A PowerShell 7 tab in winvm installing Git with winget and listing C:\work." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/terminal.light.jpg" width="1200" height="675" alt="A PowerShell 7 tab in winvm installing Git with winget and listing C:\work." loading="lazy">
</figure>
</section>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Files in Windows</h2>
<p>Windows' C:\ drive opens in Finder like any other folder. Save from a Mac app straight into Windows, or open a Windows log in your Mac editor.</p>
<p>It works the other way too. Share a Mac folder and it shows up in Windows as drive Z:. A Windows program watching that folder sees your Mac edits about a second later.</p>
<pre class="landing-code"><code>winvm files open c
winvm get 'C:\work\test.log' ./test.log</code></pre>
<p>Drag files between the <strong>Files in Windows</strong> window and Finder. Copied text moves both ways while the winvm window is in front.</p>
<p><a href="/winvm/files/">More about files</a></p>
</div>
<figure class="landing-shot landing-window landing-window--files">
  <img class="light:sl-hidden" src="/winvm/landing/files.dark.jpg" width="1400" height="851" alt="winvm's file window showing the Windows Administrator desktop folder." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/files.light.jpg" width="1400" height="851" alt="winvm's file window showing the Windows Administrator desktop folder." loading="lazy">
  <span class="landing-window__lights" aria-hidden="true"><i></i><i></i><i></i></span>
</figure>
</section>

<section class="landing-feature landing-feature--flip not-content">
<div class="landing-feature__text">
<h2>Use with Claude</h2>
<p>Claude can use Windows. It takes screenshots, clicks, types, runs PowerShell and copies files in and out. It can click a button by its name, so it doesn't have to guess coordinates from a picture. A screenshot takes 39 ms and a click 155 ms.</p>
<p>Click <strong>Use with Claude</strong> and then <strong>Add</strong> for Claude Code or Claude Desktop. From a terminal it's one command.</p>
<pre class="landing-code"><code>winvm mcp install claude-code</code></pre>
<p><a href="/winvm/cua/">What Claude can do in Windows</a></p>
</div>
<figure class="landing-shot">
  <img class="light:sl-hidden" src="/winvm/landing/claude.dark.jpg" width="1200" height="675" alt="winvm's Use with Claude panel with Add buttons for Claude Code and Claude Desktop." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/claude.light.jpg" width="1200" height="675" alt="winvm's Use with Claude panel with Add buttons for Claude Code and Claude Desktop." loading="lazy">
</figure>
</section>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Machines</h2>
<p>Run several Windows machines at the same time, each with its own disk, saves and settings. Switching between them from the machine menu is instant, and the rest keep running.</p>
<p>A new machine shares the Windows image underneath, so it starts at about 200 MB of disk instead of another 15 GB. Memory is the real limit. Each running machine gets 8 GiB by default.</p>
<pre class="landing-code"><code>winvm create -i scratch
winvm start -i scratch
winvm list</code></pre>
<p><a href="/winvm/setup/">Setting up</a></p>
</div>
<figure class="landing-shot">
  <img class="light:sl-hidden" src="/winvm/landing/new-machine.dark.jpg" width="838" height="557" alt="winvm's New Windows machine dialog asking for a name." loading="lazy">
  <img class="dark:sl-hidden" src="/winvm/landing/new-machine.light.jpg" width="838" height="557" alt="winvm's New Windows machine dialog asking for a name." loading="lazy">
</figure>
</section>

<section class="landing-feature not-content">
<div class="landing-feature__text">
<h2>Test pools</h2>
<p>For testing on Windows the way CI does, without waiting on CI. A test job is a YAML file shaped like a GitHub Actions workflow. It lists files to copy in, steps to run and artifacts to bring back.</p>
<p><code>winvm test</code> runs a folder of jobs across a pool of machines. It prepares one golden machine, clones it to the others in about a second each, and resets every machine to the golden before each job. No job sees what the last one left behind. A failed job comes back with a screenshot and its artifacts, and the run writes JUnit and JSON reports.</p>
<pre class="landing-code"><code>winvm test jobs/ --pool 3</code></pre>
<p><a href="/winvm/pool/">Running jobs in parallel</a></p>
</div>
<figure class="landing-shot">
<pre class="landing-code landing-code--file"><code>name: maximal portable zip smoke
timeout: 5m
env:
  APP: C:\work\portable
files:
  - release: stuffbucket/maximal
    pattern: "maximal-*-windows-x64.zip"
    dest: C:\work\
steps:
  - name: unpack
    shell: cmd
    run: |
      mkdir "%APP%"
      for %%f in (C:\work\maximal-*-windows-x64.zip) do tar -xf "%%f" -C "%APP%"
  - name: maximal debug --json
    shell: cmd
    run: |
      "%APP%\maximal.exe" debug --json &gt; C:\work\debug.json</code></pre>
  <figcaption>Trimmed from jobs/maximal/zip.yml in the winvm repository.</figcaption>
</figure>
</section>

<hr class="landing-divider">
