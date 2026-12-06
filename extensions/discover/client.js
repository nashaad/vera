(() => {
    const channel = "vera-discover-v1";
    const root = document.getElementById("root");
    const posts = Array.isArray(window.discoverFeed?.posts) ? window.discoverFeed.posts : [];
    const themeKeys = {
        "bg": "--discover-bg",
        "surface": "--discover-surface",
        "surface-raised": "--discover-surface-raised",
        "surface-menu": "--discover-surface-menu",
        "border": "--discover-border",
        "border-strong": "--discover-border-strong",
        "text": "--discover-text",
        "muted": "--discover-muted",
        "dim": "--discover-dim",
        "accent": "--discover-accent",
        "accent-text": "--discover-accent-text",
        "success": "--discover-success",
        "warning": "--discover-warning",
        "danger": "--discover-danger",
    };
    let models;
    let shared = false;
    let onlyMine = false;
    let connected = false;
    let selected;
    let postIndex = 0;
    let axis = "cost";

    applyTheme(new URLSearchParams(location.hash.slice(1)).get("theme"));

    function applyTheme(raw) {
        if (raw === null || raw === "") return;
        let values;
        try {
            values = JSON.parse(raw);
        } catch {
            return;
        }
        if (typeof values !== "object" || values === null) return;
        for (const [key, variable] of Object.entries(themeKeys)) {
            const value = values[key];
            if (typeof value === "string" && value.length > 0 && value.length <= 64) {
                document.documentElement.style.setProperty(variable, value);
            }
        }
        if (values.scheme === "light" || values.scheme === "dark") {
            document.documentElement.style.colorScheme = values.scheme;
        }
    }

    function send(type, value) {
        const message = { channel, type };
        if (type === "post-models") message.models = value;
        if (type === "open-post") message.url = value;
        if (type === "only-mine") message.value = value === true;
        parent.postMessage(message, "*");
    }

    function sendSelect(id) {
        const message = { channel, type: "select", model: id };
        const point = currentPost() === undefined ? undefined : pointFor(currentPost(), id);
        if (point?.provider !== undefined) message.provider = point.provider;
        parent.postMessage(message, "*");
    }

    function node(tag, className, text) {
        const result = document.createElement(tag);
        if (className !== undefined) result.className = className;
        if (text !== undefined) result.textContent = text;
        return result;
    }

    function svgNode(tag, className) {
        const result = document.createElementNS("http://www.w3.org/2000/svg", tag);
        if (className !== undefined) result.setAttribute("class", className);
        return result;
    }

    function currentPost() {
        return posts[postIndex];
    }

    function pointFor(post, id) {
        return post.points.find((point) => point.id === id);
    }

    function hasModel(id) {
        return Array.isArray(models) && models.some((model) => model !== null && typeof model === "object" && model.model === id);
    }

    function defaultSelection(post) {
        return post.picks[0]?.model ?? post.points[0]?.id;
    }

    function visiblePoints(post) {
        return post.points.filter((point) => !shared || !onlyMine || hasModel(point.id));
    }

    function postModelIds(post) {
        const ids = [];
        for (const pick of post.picks) if (!ids.includes(pick.model)) ids.push(pick.model);
        for (const point of post.points) if (!ids.includes(point.id)) ids.push(point.id);
        return ids;
    }

    function sendPostModels(post) {
        send("post-models", postModelIds(post));
    }

    function drawShare(post) {
        if (!connected) return undefined;
        const banner = node("div", "share");
        banner.dataset.shared = String(shared);
        if (shared) {
            const ids = postModelIds(post);
            const mine = ids.filter((id) => hasModel(id)).length;
            banner.append(node("span", "share-check", "✓"));
            banner.append(node("p", "share-copy", `Model list shared${ids.length === 0 ? "" : ` · ${mine} of ${ids.length} in this post are yours`}`));
            const label = node("label", "share-only-mine");
            const input = node("input");
            input.type = "checkbox";
            input.checked = onlyMine;
            input.addEventListener("change", () => send("only-mine", input.checked));
            label.append(input, " Only mine");
            const stop = node("button", "share-text", "Stop sharing");
            stop.type = "button";
            stop.addEventListener("click", () => send("stop-sharing"));
            banner.append(label, stop);
        } else {
            banner.append(node("p", "share-copy", "Showing every model in the post. Share your model list to see which ones you can use."));
            const personalize = node("button", "share-action", "Personalize…");
            personalize.type = "button";
            personalize.addEventListener("click", () => send("request-model-list"));
            banner.append(personalize);
        }
        return banner;
    }

    function choose(id, announce) {
        selected = id;
        if (announce) {
            sendSelect(id);
            send("pick");
        }
        draw();
    }

    function selectPost(index) {
        postIndex = index;
        selected = defaultSelection(posts[index]);
        sendSelect(selected);
        sendPostModels(posts[index]);
        send("post");
        draw();
    }

    function formatDate(value) {
        const date = new Date(`${value}T00:00:00`);
        return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    }

    function draw() {
        root.replaceChildren();
        const page = node("div", "page");
        const head = node("header", "page-head");
        head.append(node("span", "page-title", "Discover"), node("span", "badge", "Extension"));
        page.append(head);
        const post = currentPost();
        if (post === undefined) {
            page.append(node("p", "empty", "No comparisons have been posted yet."));
            root.append(page);
            return;
        }
        const share = drawShare(post);
        if (share !== undefined) page.append(share);
        page.append(
            node("div", "byline", `Vera Picks · posted ${formatDate(post.date)} by the Vera team`),
            node("h2", "post-title", post.title),
        );

        const picks = node("div", "picks");
        for (const pick of post.picks) {
            const button = node("button", "pick");
            button.type = "button";
            button.setAttribute("aria-pressed", String(selected === pick.model));
            button.append(node("span", "pick-role", pick.role));
            button.append(node("span", "pick-name", pointFor(post, pick.model)?.name ?? pick.model));
            if (pick.blurb !== "") button.append(node("span", "pick-blurb", pick.blurb));
            button.addEventListener("click", () => choose(pick.model, true));
            picks.append(button);
        }
        page.append(picks);

        const points = visiblePoints(post);
        const chartHead = node("div", "chart-head");
        const legend = node("span", "legend");
        legend.append(node("i"), "Pareto frontier");
        const segmented = node("div", "segmented");
        segmented.setAttribute("role", "group");
        segmented.setAttribute("aria-label", "X axis");
        for (const [label, value] of [["Cost", "cost"], ["Time", "time"]]) {
            const button = node("button", undefined, label);
            button.type = "button";
            button.setAttribute("aria-pressed", String(axis === value));
            button.addEventListener("click", () => { axis = value; draw(); });
            segmented.append(button);
        }
        chartHead.append(legend, segmented);
        page.append(chartHead);

        if (points.length === 0) {
            page.append(node("p", "empty", "No models here are on your providers."));
        } else {
            const chart = drawChart(post, points);
            page.append(chart);
            page.append(node("p", "caption", `${axis === "cost" ? "Cost per task" : "Time per task"} · ${post.index ?? "Agent Arena Index"}`));
        }

        const point = pointFor(post, selected) ?? points[0];
        if (point !== undefined) page.append(drawDetail(post, point));
        if (posts.length > 1) page.append(drawEarlier());
        root.append(page);
    }

    function drawChart(post, points) {
        const width = 460;
        const height = 250;
        const left = 44;
        const right = 14;
        const top = 16;
        const bottom = 30;
        const plotWidth = width - left - right;
        const plotHeight = height - top - bottom;
        const cost = axis === "cost";
        const values = points.map((point) => cost ? Math.max(point.costPerTask, 0.0001) : point.timePerTask);
        const low = Math.min(...values);
        const high = Math.max(...values);
        const ticks = cost ? logTicks(low, high) : timeTicks(low, high);
        const xLow = cost ? Math.max(ticks[0] * 0.8, 0.0001) : Math.min(0, ticks[0]);
        const xHigh = cost ? ticks[ticks.length - 1] * 1.25 : ticks[ticks.length - 1] * 1.15;
        const scores = points.map((point) => point.score);
        const yLow = Math.floor((Math.min(...scores) - 5) / 10) * 10;
        const yHigh = Math.ceil((Math.max(...scores) + 5) / 10) * 10;
        const yStep = Math.max(10, Math.ceil((yHigh - yLow) / 4 / 10) * 10);
        const xAt = (point) => {
            const value = cost ? Math.max(point.costPerTask, 0.0001) : point.timePerTask;
            const ratio = cost
                ? (Math.log10(value) - Math.log10(xLow)) / (Math.log10(xHigh) - Math.log10(xLow))
                : (value - xLow) / (xHigh - xLow);
            return left + Math.min(1, Math.max(0, ratio)) * plotWidth;
        };
        const yAt = (score) => top + plotHeight - ((score - yLow) / (yHigh - yLow)) * plotHeight;
        const svg = svgNode("svg", "chart");
        svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
        svg.setAttribute("role", "group");
        svg.setAttribute("aria-label", `Model comparison by ${cost ? "cost" : "time"}`);

        for (let score = yLow; score <= yHigh; score += yStep) {
            const y = yAt(score);
            const line = svgNode("line", "grid");
            line.setAttribute("x1", String(left));
            line.setAttribute("x2", String(width - right));
            line.setAttribute("y1", String(y));
            line.setAttribute("y2", String(y));
            svg.append(line);
            const label = svgNode("text");
            label.setAttribute("x", String(left - 6));
            label.setAttribute("y", String(y + 3));
            label.setAttribute("text-anchor", "end");
            label.textContent = String(score);
            svg.append(label);
        }
        for (const tick of ticks) {
            const ratio = cost
                ? (Math.log10(tick) - Math.log10(xLow)) / (Math.log10(xHigh) - Math.log10(xLow))
                : (tick - xLow) / (xHigh - xLow);
            const x = left + ratio * plotWidth;
            const line = svgNode("line", "grid");
            line.setAttribute("x1", String(x));
            line.setAttribute("x2", String(x));
            line.setAttribute("y1", String(top));
            line.setAttribute("y2", String(top + plotHeight));
            svg.append(line);
            const label = svgNode("text");
            label.setAttribute("x", String(x));
            label.setAttribute("y", String(height - 9));
            label.setAttribute("text-anchor", "middle");
            label.textContent = cost ? `$${tick < 1 ? tick.toFixed(tick < 0.1 ? 3 : 2) : tick.toFixed(tick % 1 === 0 ? 0 : 2)}` : `${tick}m`;
            svg.append(label);
        }
        const axisX = svgNode("line", "axis");
        axisX.setAttribute("x1", String(left));
        axisX.setAttribute("x2", String(left));
        axisX.setAttribute("y1", String(top));
        axisX.setAttribute("y2", String(top + plotHeight));
        const axisY = svgNode("line", "axis");
        axisY.setAttribute("x1", String(left));
        axisY.setAttribute("x2", String(width - right));
        axisY.setAttribute("y1", String(top + plotHeight));
        axisY.setAttribute("y2", String(top + plotHeight));
        svg.append(axisX, axisY);

        const sorted = points.slice().sort((a, b) => {
            const leftValue = cost ? a.costPerTask : a.timePerTask;
            const rightValue = cost ? b.costPerTask : b.timePerTask;
            return leftValue - rightValue || b.score - a.score;
        });
        let best = -Infinity;
        const frontier = [];
        for (const point of sorted) {
            if (point.score > best) {
                best = point.score;
                frontier.push(point);
            }
        }
        const line = svgNode("polyline", "frontier");
        line.setAttribute("points", frontier.map((point) => `${xAt(point).toFixed(1)},${yAt(point.score).toFixed(1)}`).join(" "));
        svg.append(line);

        const onFrontier = new Set(frontier.map((point) => point.id));
        for (const point of points) {
            const x = xAt(point);
            const y = yAt(point.score);
            const off = onFrontier.has(point.id) ? "" : " off-frontier";
            const hollow = shared && !hasModel(point.id) ? " hollow" : "";
            const current = selected === point.id ? " selected" : "";
            if (current !== "") {
                const ring = svgNode("circle");
                ring.setAttribute("cx", String(x));
                ring.setAttribute("cy", String(y));
                ring.setAttribute("r", "8.5");
                ring.setAttribute("fill", "none");
                ring.setAttribute("stroke", "var(--discover-text)");
                ring.setAttribute("stroke-width", "1.5");
                ring.setAttribute("pointer-events", "none");
                svg.append(ring);
            }
            const circle = svgNode("circle", `point${off}${hollow}${current}`);
            circle.setAttribute("cx", String(x));
            circle.setAttribute("cy", String(y));
            circle.setAttribute("r", "5");
            circle.setAttribute("tabindex", "0");
            circle.setAttribute("role", "button");
            circle.setAttribute("aria-label", `${point.name}, score ${point.score}${hollow === "" ? "" : ", not on your providers"}`);
            circle.addEventListener("click", () => choose(point.id, true));
            circle.addEventListener("keydown", (event) => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    choose(point.id, true);
                }
            });
            svg.append(circle);
        }

        const labelIds = [];
        for (const pick of post.picks) if (!labelIds.includes(pick.model)) labelIds.push(pick.model);
        if (selected !== undefined && !labelIds.includes(selected)) labelIds.push(selected);
        for (const id of labelIds) {
            const point = pointFor(post, id);
            if (point === undefined || !points.includes(point)) continue;
            const x = xAt(point);
            const y = yAt(point.score);
            const label = svgNode("text", "point-label");
            const rightSide = x > left + plotWidth * 0.62;
            label.setAttribute("x", String(rightSide ? x - 8 : x + 8));
            label.setAttribute("y", String(y - 8));
            label.setAttribute("text-anchor", rightSide ? "end" : "start");
            label.textContent = point.name;
            svg.append(label);
        }
        return svg;
    }

    function logTicks(low, high) {
        const ticks = [];
        const start = Math.floor(Math.log10(Math.max(low, 0.0001))) - 1;
        const end = Math.ceil(Math.log10(Math.max(high, 0.0001))) + 1;
        for (let exponent = start; exponent <= end; exponent += 1) {
            for (const multiplier of [1, 2, 5]) {
                const value = multiplier * 10 ** exponent;
                if (value >= low * 0.75 && value <= high * 1.33) ticks.push(Number(value.toPrecision(3)));
            }
        }
        if (ticks.length >= 2) return ticks;
        return low === high ? [low] : [low, high];
    }

    function timeTicks(low, high) {
        const ticks = [1, 2, 5, 10, 15, 30, 60, 120, 300].filter((value) => value >= low * 0.8 && value <= high * 1.3);
        if (ticks.length >= 2) return ticks;
        return low === high ? [low] : [low, Math.max(low * 1.5, high)];
    }

    function drawDetail(post, point) {
        const detail = node("section", "detail");
        const head = node("div", "detail-head");
        head.append(node("h3", undefined, point.name), node("p", "maker", point.maker));
        const stats = node("div", "stats");
        for (const [label, value] of [
            ["Index", point.score.toLocaleString()],
            ["Per task", `$${point.costPerTask.toFixed(point.costPerTask < 0.1 ? 3 : 2)}`],
            ["Time / task", `${point.timePerTask} min`],
        ]) {
            const cell = node("div");
            cell.append(node("span", undefined, label), node("strong", undefined, value));
            stats.append(cell);
        }
        detail.append(head, stats, node("p", "note", point.note));
        if (typeof post.url === "string" && post.url.startsWith("https://")) {
            const link = node("a", "post-link", "Read the post");
            link.href = post.url;
            link.rel = "noreferrer";
            link.target = "_blank";
            link.addEventListener("click", (event) => {
                event.preventDefault();
                send("open-post", post.url);
            });
            detail.append(link);
        }
        return detail;
    }

    function drawEarlier() {
        const earlier = node("nav", "earlier");
        earlier.setAttribute("aria-label", "Earlier posts");
        earlier.append(node("h3", undefined, "Earlier posts"));
        posts.forEach((post, index) => {
            if (index === postIndex) return;
            const button = node("button", undefined, `${post.title} · ${formatDate(post.date)}`);
            button.type = "button";
            button.addEventListener("click", () => selectPost(index));
            earlier.append(button);
        });
        return earlier;
    }

    window.addEventListener("message", (event) => {
        if (event.source !== parent) return;
        const data = event.data;
        if (data === null || typeof data !== "object" || data.channel !== channel || data.type !== "model-list") return;
        connected = true;
        shared = data.shared === true;
        onlyMine = shared && data.onlyMine === true;
        models = shared && Array.isArray(data.models)
            ? data.models.filter((model) => model !== null && typeof model === "object" && typeof model.model === "string")
            : undefined;
        const post = currentPost();
        if (post !== undefined) {
            sendPostModels(post);
            if (selected === undefined) selected = defaultSelection(post);
            if (onlyMine && selected !== undefined && !hasModel(selected)) {
                const fallback = visiblePoints(post)[0]?.id;
                if (fallback !== undefined) {
                    selected = fallback;
                    sendSelect(fallback);
                }
            }
        }
        draw();
    });

    const first = currentPost();
    if (first !== undefined) {
        selected = defaultSelection(first);
        if (selected !== undefined) sendSelect(selected);
        sendPostModels(first);
    }
    draw();
})();
