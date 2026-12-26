(async () => {
  if (!["http://127.0.0.1:3000", "http://localhost:3000"].includes(location.origin)) return;
  const host = document.createElement("div");
  const root = host.attachShadow({ mode: "closed" });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(await (await fetch(chrome.runtime.getURL("overlay.css"))).text());
  root.adoptedStyleSheets = [sheet];
  root.innerHTML = `<main>
    <canvas></canvas><div id="box" hidden></div>
    <button id="pill">Hub Overlay</button>
    <aside hidden>
      <header><strong>Hub Overlay</strong><button id="close" aria-label="Minimize">−</button></header>
      <section><button id="pick">Pick Element</button><button id="draw">Draw</button><small id="note"></small></section>
      <button hidden id="chip" title="Remove selection"></button>
      <article role="log"></article>
      <textarea rows="3" aria-label="Prompt" placeholder="What should change?"></textarea>
      <footer><label>Agent <select><option value="">Bridge default</option><option>codex</option><option>agy</option><option>claude</option></select></label><input id="token" type="password" aria-label="Bridge token" placeholder="Live token" autocomplete="off"><button id="send">Send</button></footer>
    </aside>
    <nav hidden><small></small><button id="red">Red</button><button id="green">Emerald</button>
      <button id="clear">Clear</button><button id="done">Done</button></nav>
  </main>`;
  document.documentElement.append(host);
  for (const type of ["keydown", "keyup", "keypress", "pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "wheel", "input"]) {
    host.addEventListener(type, e => {
      if (type === "keydown" && e.key === "Escape" && ["pick", "draw"].includes(mode)) return;
      e.stopPropagation();
    });
  }
  const $ = selector => root.querySelector(selector);
  const canvas = $("canvas"), ctx = canvas.getContext("2d"), box = $("#box");
  const input = $("textarea"), log = $("article"), chip = $("#chip");
  let mode, selection = null, ink = false, color, pointer;
  function show(next) {
    mode = next;
    $("aside").hidden = next !== "chat";
    $("#pill").hidden = next !== "closed";
    $("nav").hidden = !["pick", "draw"].includes(next);
    $("nav small").textContent = next === "pick" ? "Pick Element · Esc to cancel" : "";
    for (const id of ["red", "green", "clear"]) $("#" + id).hidden = next !== "draw";
    canvas.classList.toggle("active", next === "draw");
    box.hidden = true;
    pointer = undefined;
    $("#note").textContent = ink ? "Drawing attached" : "";
  }
  function toggle() { show(mode === "closed" ? "chat" : "closed"); }
  show("closed");
  $("#pill").onclick = $("#close").onclick = toggle;
  chrome.runtime.onMessage.addListener(message => {
    if (message.type === "TOGGLE_OVERLAY") toggle();
  });
  $("#pick").onclick = () => show("pick");
  $("#draw").onclick = () => show("draw");
  $("#done").onclick = () => show("chat");
  window.addEventListener("keydown", e => {
    if (e.key === "Escape" && ["pick", "draw"].includes(mode)) {
      e.stopImmediatePropagation();
      show("chat");
    }
  }, true);
  function rect(el) {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height };
  }
  function selector(el) {
    const parts = [];
    for (let node = el; node; node = node.parentElement) {
      if (node.id) {
        parts.unshift("#" + CSS.escape(node.id));
        break;
      }
      const index = node.parentElement ? Array.from(node.parentElement.children).indexOf(node) + 1 : 1;
      parts.unshift(CSS.escape(node.localName) + ":nth-child(" + index + ")");
    }
    return parts.join(" > ");
  }
  function describe(el) {
    const headings = "h1,h2,h3,h4,h5,h6,[role=heading]";
    let heading, hint;
    for (let n = el; n; n = n.parentElement) {
      heading ||= n.matches(headings) ? n : n.querySelector(headings);
      hint ||= n.getAttribute("data-component") || n.getAttribute("data-testid") || n.getAttribute("aria-label");
      if (hint && heading) break;
    }
    return { tag: el.localName, id: el.id, className: el.getAttribute("class") || "",
      selector: selector(el), textSnippet: (el.innerText ?? el.textContent ?? "").trim().slice(0, 240),
      rect: rect(el), nearestHeading: heading?.textContent.trim().slice(0, 120) || "",
      componentHint: hint || el.closest("section,article,nav,main,header,footer")?.localName || "", url: location.href };
  }
  window.addEventListener("pointermove", e => {
    if (mode !== "pick") return;
    box.hidden = e.target === host;
    if (box.hidden) return;
    const { x, y, width, height } = rect(e.target);
    Object.assign(box.style, { left: x + "px", top: y + "px", width: width + "px", height: height + "px" });
  }, true);
  for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) {
    window.addEventListener(type, e => {
      if (mode !== "pick" || e.target === host) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type !== "click") return;
      selection = describe(e.target);
      chip.textContent = "×  " + (selection.id ? "#" + selection.id : selection.tag + " · " + selection.textSnippet);
      chip.hidden = false;
      show("chat");
    }, true);
  }
  chip.onclick = () => { selection = null; chip.hidden = true; };

  function reset() {
    canvas.width = Math.round(innerWidth * devicePixelRatio);
    canvas.height = Math.round(innerHeight * devicePixelRatio);
    ctx.scale(devicePixelRatio, devicePixelRatio);
    ink = false;
    pointer = undefined;
    $("#note").textContent = "";
  }
  reset();
  window.addEventListener("resize", reset);
  $("#clear").onclick = reset;
  function choose(red) {
    color = red ? "#f85149" : "#3fb950";
    $("#red").ariaPressed = String(red);
    $("#green").ariaPressed = String(!red);
  }
  choose(true);
  $("#red").onclick = () => choose(true);
  $("#green").onclick = () => choose(false);
  let startX = 0, startY = 0;
  canvas.onpointerdown = e => {
    pointer = e.pointerId;
    startX = e.clientX;
    startY = e.clientY;
    canvas.setPointerCapture(pointer);
    ctx.lineWidth = 3;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(e.clientX, e.clientY);
  };
  canvas.onpointermove = e => {
    if (pointer !== e.pointerId) return;
    if (!ink && Math.hypot(e.clientX - startX, e.clientY - startY) < 2) return;
    ctx.lineTo(e.clientX, e.clientY);
    ctx.stroke();
    ink = true;
  };
  canvas.onlostpointercapture = () => { pointer = undefined; };

  async function capture() {
    const output = document.createElement("canvas");
    output.width = canvas.width;
    output.height = canvas.height;
    const context = output.getContext("2d");
    context.drawImage(canvas, 0, 0);
    $("main").hidden = true;
    try {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const result = await chrome.runtime.sendMessage({ type: "captureVisibleTab" });
      if (!result.ok) throw new Error(result.error);
      const image = new Image();
      image.src = result.dataUrl;
      await image.decode();
      context.globalCompositeOperation = "destination-over";
      context.drawImage(image, 0, 0, output.width, output.height);
      return output.toDataURL("image/png");
    } finally {
      $("main").hidden = false;
    }
  }
  function entry(text) {
    const line = document.createElement("p");
    line.textContent = text;
    log.append(line);
    log.scrollTop = log.scrollHeight;
    return line;
  }
  $("#send").onclick = async () => {
    const prompt = input.value.trim();
    if (!prompt) return input.focus();
    $("#send").disabled = true;
    entry("You · " + prompt);
    const status = entry(ink ? "Capturing…" : "Sending…");
    try {
      const payload = { prompt, url: location.href, selectedElement: selection,
        harness: $("select").value || undefined, annotatedImageDataUrl: ink ? await capture() : null };
      status.textContent = "Waiting for agent…";
      const headers = { "Content-Type": "application/json" };
      const token = $("#token").value.trim();
      if (token) headers["X-Hub-Overlay-Token"] = token;
      const response = await fetch("http://127.0.0.1:3789/api/overlay/edit", {
        method: "POST", headers, body: JSON.stringify(payload)
      }).catch(() => { throw new Error("Bridge offline · Run node bridge-server.mjs"); });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || "Bridge failed");
      status.textContent = data.harness + " · " + data.summary;
      if (input.value.trim() === prompt) input.value = "";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      $("#send").disabled = false;
    }
  };
})();
