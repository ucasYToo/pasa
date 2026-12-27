import { t } from "./i18n.js";

export const statusLabels = {
  online: t("在线", "Online"), offline: t("离线", "Offline"), unknown: t("状态未知", "Unknown"),
  disabled: t("已停用", "Disabled"),
};
export const directions = { in: t("对方请求本机", "To this node"), out: t("本机请求对方", "From this node") };
export const isExpired = item => item.expiresAt > 0 && item.expiresAt <= Date.now();
export const mode = item => item.policy?.[item.capability === "worker" ? "dispatch" : "consult"] ?? "allow";
export const active = item => !item.stale && !isExpired(item) && item.remaining !== 0 && mode(item) !== "deny";

// Presence is independent of access. No probing, no inference from old tasks.
// Bound grants are the only links. A hub member may be visible with no edge.
export function presence(snapshot, item) {
  if (!snapshot.enabled) return "unknown";
  if (item.hubId) {
    const hub = snapshot.hub;
    if (item.hubId !== hub?.id || hub.status !== "online") return "unknown";
    return hub.nodes.some(other => other.nodeId === item.nodeId) ? "online" : "offline";
  }
  return item.online === true ? "online" : item.online === false ? "offline" : "unknown";
}

export function meshIndex(snapshot) {
  const nodes = new Map(), owners = new Map();
  function node({ nodeId, name }) {
    if (!nodes.has(nodeId)) nodes.set(nodeId, { nodeId, name, in: [], out: [], tasks: [], status: "unknown" });
    return nodes.get(nodeId);
  }
  for (const [side, links] of [["in", snapshot.grants], ["out", snapshot.peers]]) {
    for (const link of links) {
      if (!link.nodeId) continue;
      const other = node(link);
      other[side].push(link);
      const state = presence(snapshot, link);
      if (other.status !== "online" && state !== "unknown") other.status = state;
      owners.set(link.id, other);
    }
  }
  if (snapshot.enabled && snapshot.hub?.status === "online") {
    for (const item of snapshot.hub.nodes) {
      if (item.nodeId !== snapshot.nodeId) node(item).status = "online";
    }
  }
  for (const task of snapshot.tasks) {
    const other = task.nodeId ? nodes.get(task.nodeId) : owners.get(task.grantId);
    other?.tasks.push(task);
  }
  return [...nodes.values()];
}

const slots = [
  [],
  [[76, 36]],
  [[19, 59], [81, 30]],
  [[17, 44], [77, 18], [82, 70]],
  [[21, 22], [78, 20], [80, 69], [22, 72]],
  [[13, 45], [29, 17], [76, 19], [76, 72], [29, 73]],
  [[13, 45], [29, 17], [71, 17], [87, 45], [72, 73], [28, 73]],
];


function svg(tag, attributes) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  return element;
}
function place(button, [x, y]) {
  button.style.left = x + "%";
  button.style.top = y + "%";
  return button;
}

export function createGraph(ctx, select) {
  const { el, div, button, icon } = ctx;
  const map = div("mx-map");
  const stars = svg("svg", { class: "scene mx-stars", "aria-hidden": true, viewBox: "0 0 1000 500", preserveAspectRatio: "xMidYMid slice" });
  // A fixed celestial backdrop keeps the map stable while its data changes.
  for (let i = 1; i <= 220; i++) {
    const x = (i * 4231) % 997, y = (i * i * 101) % 499;
    stars.append(svg("circle", { cx: x, cy: y, r: i % 7 ? .8 : 1.5, fill: "#dbecff", opacity: .12 + i % 13 / 25 }));
    if (i % 27 === 0) stars.append(svg("path", { d: "M" + (x - 5) + " " + y + "h10m-5 -5v10", stroke: "#c2eaff", opacity: .66 }));
  }
  const heading = div("mx-sky-heading", icon("mesh"), t("协作星图", "Network map"));
  const counter = el("span");
  const legend = div("mx-legend", el("span", "mx-out", directions.out), el("span", "mx-in", directions.in),
    el("span", "", el("i", "mx-dot online"), statusLabels.online));
  const prev = button("", () => turn(-1), "‹");
  const next = button("", () => turn(1), "›");
  prev.setAttribute("aria-label", t("上一组节点", "Previous nodes"));
  next.setAttribute("aria-label", t("下一组节点", "Next nodes"));
  const pageNumber = el("span");
  const pages = div("mx-pages", prev, pageNumber, next);
  const element = div("mx-sky", stars, div("mx-orbits", el("i"), el("i"), el("i")),
    div("mx-sky-head", heading, counter), map, div("mx-sky-foot", legend, pages));
  let page = 0, lastSelection, key, model;
  function turn(step) {
    page += step;
    draw();
  }

  function draw() {
    const { self, nodes, selected, direction } = model;
    const width = map.clientWidth ?? 900;
    const small = width < 565;
    const size = small ? 2 : width < 830 ? 4 : 6;
    const total = Math.ceil(nodes.length / size);
    if (selected && lastSelection !== selected) page = Math.floor(nodes.findIndex(n => n.nodeId === selected) / size);
    lastSelection = selected;
    page = Math.max(0, Math.min(total - 1, page));
    const group = nodes.slice(page * size, (page + 1) * size);
    const newKey = JSON.stringify([self, group, nodes.length, page, size, selected, direction]);
    if (key === newKey) return;
    key = newKey;
    pages.hidden = total < 2;
    prev.disabled = page === 0;
    next.disabled = page === total - 1;
    pageNumber.textContent = page + 1 + " / " + total;
    counter.textContent = t((nodes.length + 1) + " 个节点", "{0} nodes", nodes.length + 1);
    if (!nodes.length) counter.textContent = t("本机", "This node");
    const center = group.length === 1 ? [24, 55] : [50, group.length ? 44 : 39];
    const paths = svg("svg", { class: "scene mx-paths", viewBox: "0 0 100 100", preserveAspectRatio: "none", "aria-hidden": true });
    const buttons = [];
    const toggles = [];
    function planet(node, point, isSelf = false) {
      const selectedNode = selected === node.nodeId;
      const status = statusLabels[node.status];
      const name = node.name || node.nodeId.slice(0, 10);
      const tone = isSelf ? " mx-self" : group.indexOf(node) % 2 ? " mx-teal" : "";
      const planet = button("mx-planet" + tone + (point[1] < 25 ? " mx-north" : ""), () => select(isSelf ? null : node.nodeId),
        el("span", "mx-orb", icon(isSelf ? "brand" : "local"), el("i", "mx-dot " + node.status)),
        el("span", "mx-name", name), isSelf && el("span", "mx-home", t("本机", "This node")));
      planet.title = name + " · " + status + " · " + node.nodeId;
      planet.setAttribute("aria-label", planet.title);
      planet.setAttribute("aria-pressed", String(selectedNode));
      toggles.push(place(planet, point));
    }
    function edge(node, to, side, dual) {
      const inbound = side === "in";
      const [from, end] = inbound ? [to, center] : [center, to];
      const dx = end[0] - from[0], dy = end[1] - from[1];
      const bend = (dual ? 1 : .72) * (group.length > 4 ? 5.5 : 9) / Math.hypot(dx, dy);
      const cx = (from[0] + end[0]) / 2 - dy * bend;
      const cy = (from[1] + end[1]) / 2 + dx * bend * (small ? 1 : 1.55);
      const d = "M" + from + " Q" + cx + "," + cy + " " + end;
      const running = self.status === "online" && node.status !== "offline" && node.tasks.filter(job => job.direction === side && job.status === "running").length;
      const picked = node.nodeId === selected && (!direction || direction === side);
      const enabled = node[side].some(active);
      const tone = "mx-" + side + (!enabled ? " mx-dormant" : picked ? " mx-picked" : "");
      const line = svg("g", { class: tone });
      const path = (cls) => svg("path", { d, class: cls, "vector-effect": "non-scaling-stroke", pathLength: 100 });
      line.append(path("mx-glow"), path("mx-route"));
      if (running) line.append(path("mx-flow"));
      const hit = path("mx-hit");
      hit.onclick = () => select(node.nodeId, side);
      line.append(hit);
      paths.append(line);
      const arrow = icon("arrow");
      if (arrow.style) arrow.style.transform = "rotate(" + Math.atan2(dy, dx * (small ? 1 : 2)) + "rad)";
      const badge = button("mx-arrow " + tone, hit.onclick, arrow, running ? String(running) : "");
      badge.title = (inbound ? node.name + " → " + self.name : self.name + " → " + node.name) +
        (running ? " · " + t(running + " 项运行中", "{0} running", running) : "");
      badge.setAttribute("aria-label", badge.title);
      badge.setAttribute("aria-pressed", String(picked));
      buttons.push(place(badge, [(from[0] + cx * 2 + end[0]) / 4, (from[1] + cy * 2 + end[1]) / 4]));
    }
    planet(self, center, true);
    group.forEach((node, i) => {
      const point = slots[group.length][i];
      const dual = node.in.length && node.out.length;
      if (node.in.length) edge(node, point, "in", dual);
      if (node.out.length) edge(node, point, "out", dual);
      planet(node, point);
    });
    map.replaceChildren(paths, ...buttons, ...toggles);
    if (!group.length) map.append(div("mx-wait", self.status === "online" ?
      t("邀请其他 Pasa，或使用对方的邀请码", "Invite another Pasa or use their pairing code") :
      t("开启 Mesh，连接其他 Pasa", "Enable Mesh to connect other Pasa instances")));
  }
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    if (model) draw();
  }) : null;
  observer?.observe(map);
  return { element, update(next) { model = next; draw(); }, dispose() { observer?.disconnect(); } };
}
