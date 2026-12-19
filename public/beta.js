(function () {
  "use strict";

  const EXEMPLO_CNPJ = "53113791000122";
  const PAGE_SIZE = 10;

  function onlyDigits(s) {
    return String(s || "").replace(/\D/g, "");
  }

  function maskCnpj(v) {
    const d = onlyDigits(v).slice(0, 14);
    let out = d;
    if (d.length > 12) out = d.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{1,2}).*/, "$1.$2.$3/$4-$5");
    else if (d.length > 8) out = d.replace(/^(\d{2})(\d{3})(\d{3})(\d{1,4}).*/, "$1.$2.$3/$4");
    else if (d.length > 5) out = d.replace(/^(\d{2})(\d{3})(\d{1,3}).*/, "$1.$2.$3");
    else if (d.length > 2) out = d.replace(/^(\d{2})(\d{1,3}).*/, "$1.$2");
    return out;
  }

  function maskPhone(v) {
    const d = onlyDigits(v).slice(0, 11);
    if (d.length > 10) return d.replace(/^(\d{2})(\d{5})(\d{4}).*/, "($1) $2-$3");
    if (d.length > 6) return d.replace(/^(\d{2})(\d{4})(\d{1,4}).*/, "($1) $2-$3");
    if (d.length > 2) return d.replace(/^(\d{2})(\d{1,4}).*/, "($1) $2");
    return d;
  }

  function isValidCnpj(input) {
    const d = onlyDigits(input);
    if (d.length !== 14 || /^(\d)\1{13}$/.test(d)) return false;
    const check = (len, w) => {
      let sum = 0;
      for (let i = 0; i < len; i++) sum += Number(d[i]) * w[i];
      const r = sum % 11;
      return r < 2 ? 0 : 11 - r;
    };
    return (
      check(12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[12]) &&
      check(13, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[13])
    );
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function safeHttpUrl(u) {
    if (!u) return "";
    try {
      const parsed = new URL(String(u));
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.toString();
    } catch {
      return "";
    }
    return "";
  }

  function normalizeText(s) {
    return String(s || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "");
  }

  function formatCnae(code) {
    const d = onlyDigits(code);
    if (d.length === 7) return d.replace(/^(\d{4})(\d)(\d{2})$/, "$1-$2/$3");
    return code || "";
  }

  function formatValorLabel(item) {
    const raw = String(item.valor || "").trim();
    if (!raw || raw.toLowerCase().includes("não informado") || raw.toLowerCase().includes("nao informado") || item.valor_estimado === 0) {
      return { text: "Valor não informado", muted: true };
    }
    return { text: raw, muted: false };
  }

  function parseValorNum(item) {
    if (typeof item.valor_estimado === "number" && item.valor_estimado > 0) return item.valor_estimado;
    const raw = String(item.valor || "");
    const m = raw.replace(/[^\d,]/g, "").replace(",", ".");
    const n = Number(m);
    return Number.isFinite(n) && n > 0 ? n : -1;
  }

  function parsePrazoTs(item) {
    if (item.data_encerramento) {
      const t = Date.parse(item.data_encerramento);
      if (Number.isFinite(t)) return t;
    }
    const m = String(item.prazo || "").match(/^(\d{2})\/(\d{2})\/(\d{4})/);
    if (m) return Date.UTC(Number(m[3]), Number(m[2]) - 1, Number(m[1]));
    return Number.MAX_SAFE_INTEGER;
  }

  function renderLoading() {
    return (
      '<div class="loading-box" role="status">' +
        '<div class="loading-header">' +
          '<span class="spinner" aria-hidden="true"></span>' +
          '<span>Consultando dados públicos do CNPJ e filtrando editais abertos no PNCP…</span>' +
        '</div>' +
        '<div class="skeleton-grid" aria-hidden="true">' +
          '<div class="skeleton-card"><div class="sk sk-row"></div><div class="sk sk-title"></div><div class="sk sk-text"></div><div class="sk sk-text short"></div></div>' +
          '<div class="skeleton-card"><div class="sk sk-row"></div><div class="sk sk-title"></div><div class="sk sk-text"></div><div class="sk sk-text short"></div></div>' +
          '<div class="skeleton-card"><div class="sk sk-row"></div><div class="sk sk-title"></div><div class="sk sk-text"></div><div class="sk sk-text short"></div></div>' +
        '</div>' +
      '</div>'
    );
  }

  const formConsulta = document.getElementById("form-consulta");
  const inputConsulta = document.getElementById("cnpj-consulta");
  const btnConsultar = document.getElementById("btn-consultar");
  const btnExemplo = document.getElementById("btn-exemplo");
  const resultado = document.getElementById("resultado");

  const formWaitlist = document.getElementById("form-waitlist");
  const wlCnpj = document.getElementById("wl-cnpj");
  const wlWhatsapp = document.getElementById("wl-whatsapp");
  const btnWaitlist = document.getElementById("btn-waitlist");
  const wlFeedback = document.getElementById("waitlist-feedback");

  [inputConsulta, wlCnpj].forEach((el) => {
    if (!el) return;
    el.addEventListener("input", () => {
      el.value = maskCnpj(el.value);
    });
    el.addEventListener("paste", (e) => {
      const text = (e.clipboardData || window.clipboardData)?.getData("text");
      if (text) {
        e.preventDefault();
        el.value = maskCnpj(text);
      }
    });
  });

  if (wlWhatsapp) {
    wlWhatsapp.addEventListener("input", () => {
      wlWhatsapp.value = maskPhone(wlWhatsapp.value);
    });
  }

  const state = {
    data: null,
    items: [],
    uf: "",
    query: "",
    sort: "relevancia",
    visible: PAGE_SIZE,
  };

  function getFilteredItems() {
    const q = normalizeText(state.query.trim());
    let list = state.items.filter((item) => {
      if (state.uf && String(item.uf || "").toUpperCase() !== state.uf) return false;
      if (q) {
        const hay = normalizeText([item.objeto, item.orgao, item.motivo, item.uf].join(" "));
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (state.sort === "prazo") {
      list = [...list].sort((a, b) => parsePrazoTs(a) - parsePrazoTs(b));
    } else if (state.sort === "valor") {
      list = [...list].sort((a, b) => parseValorNum(b) - parseValorNum(a));
    }
    return list;
  }

  function renderCard(item) {
    const val = formatValorLabel(item);
    const ufText = item.uf ? escapeHtml(String(item.uf).toUpperCase()) : "";
    const prazoText = item.prazo ? "Prazo: " + escapeHtml(item.prazo) : "Prazo não informado";
    const motivoHtml = item.motivo
      ? '<span class="pill pill-motivo"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg><span>Motivo: ' + escapeHtml(item.motivo) + "</span></span>"
      : "";

    const safeUrl = safeHttpUrl(item.pncp_url);
    const linkHtml = safeUrl
      ? '<a class="btn-card-link" href="' + escapeHtml(safeUrl) + '" target="_blank" rel="noopener noreferrer"><span>Ver edital no PNCP</span><span aria-hidden="true">→</span></a>'
      : "";

    return (
      '<article class="edital-card">' +
        '<div class="edital-badges">' +
          (ufText ? '<span class="pill pill-uf">' + ufText + "</span>" : "") +
          '<span class="pill pill-prazo">' +
            '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>' +
            "<span>" + prazoText + "</span>" +
          "</span>" +
          '<span class="pill ' + (val.muted ? "pill-muted" : "pill-valor") + '">' + escapeHtml(val.text) + "</span>" +
        "</div>" +
        '<h3 class="edital-orgao">' + escapeHtml(item.orgao || "Órgão público") + "</h3>" +
        '<p class="edital-objeto">' + escapeHtml(item.objeto || "Objeto não informado.") + "</p>" +
        '<div class="edital-footer">' +
          '<div class="edital-motivo-wrap">' + motivoHtml + "</div>" +
          linkHtml +
        "</div>" +
      "</article>"
    );
  }

  function updateResultsList() {
    const listWrap = document.getElementById("resultados-lista");
    const countEl = document.getElementById("resultados-contagem");
    const moreWrap = document.getElementById("resultados-mais");
    const clearBtn = document.getElementById("btn-limpar-filtros");
    if (!listWrap || !countEl || !moreWrap) return;

    const filtered = getFilteredItems();
    const showing = filtered.slice(0, state.visible);
    const hasFilter = Boolean(state.uf || state.query.trim() || state.sort !== "relevancia");

    if (clearBtn) clearBtn.hidden = !hasFilter;

    const totalOpen = Number(state.data?.total || 0);
    const loadedTotal = state.items.length;
    if (state.uf || state.query.trim()) {
      countEl.textContent =
        "Mostrando " +
        showing.length +
        " de " +
        filtered.length +
        (filtered.length === 1 ? " edital filtrado" : " editais filtrados") +
        " · " +
        totalOpen.toLocaleString("pt-BR") +
        " abertos no total";
    } else {
      countEl.textContent =
        "Mostrando " +
        showing.length +
        " de " +
        loadedTotal +
        " editais carregados · " +
        totalOpen.toLocaleString("pt-BR") +
        " abertos no total";
    }

    if (filtered.length === 0) {
      listWrap.innerHTML =
        '<div class="empty-state">' +
          "<p><strong>Nenhum edital encontrado com esses filtros.</strong></p>" +
          "<p>Tente outro estado ou limpe a busca por palavra-chave.</p>" +
          '<button type="button" class="btn btn-secondary" id="btn-empty-clear">Limpar filtros</button>' +
        "</div>";
      moreWrap.innerHTML = "";
      const emptyClear = document.getElementById("btn-empty-clear");
      if (emptyClear) emptyClear.addEventListener("click", resetFilters);
      return;
    }

    listWrap.innerHTML = showing.map(renderCard).join("");

    if (showing.length < filtered.length) {
      const remaining = filtered.length - showing.length;
      const nextStep = Math.min(PAGE_SIZE, remaining);
      moreWrap.innerHTML =
        '<button type="button" class="btn btn-secondary btn-more" id="btn-mostrar-mais">' +
          "Mostrar mais " +
          nextStep +
          (nextStep === 1 ? " edital" : " editais") +
          " (" +
          remaining +
          " restantes)" +
        "</button>";
      const btnMore = document.getElementById("btn-mostrar-mais");
      if (btnMore) {
        btnMore.addEventListener("click", () => {
          state.visible += PAGE_SIZE;
          updateResultsList();
        });
      }
    } else {
      moreWrap.innerHTML = "";
    }
  }

  function resetFilters() {
    state.uf = "";
    state.query = "";
    state.sort = "relevancia";
    state.visible = PAGE_SIZE;
    const ufSel = document.getElementById("filtro-uf");
    const qInput = document.getElementById("filtro-busca");
    const sortSel = document.getElementById("filtro-ordem");
    if (ufSel) ufSel.value = "";
    if (qInput) qInput.value = "";
    if (sortSel) sortSel.value = "relevancia";
    updateResultsList();
  }

  function renderResultShell(data) {
    state.data = data;
    state.items = Array.isArray(data.exemplos) ? data.exemplos : [];
    state.uf = "";
    state.query = "";
    state.sort = "relevancia";
    state.visible = PAGE_SIZE;

    const total = Number(data.total || 0);
    const cnaeText = data.cnae_principal
      ? formatCnae(data.cnae_principal.codigo) + " · " + data.cnae_principal.descricao
      : "CNAE não informado";

    const ufCounts = new Map();
    for (const item of state.items) {
      const u = String(item.uf || "").trim().toUpperCase();
      if (u) ufCounts.set(u, (ufCounts.get(u) || 0) + 1);
    }
    const ufOptions = [...ufCounts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([u, count]) => '<option value="' + escapeHtml(u) + '">' + escapeHtml(u) + " (" + count + ")</option>")
      .join("");

    const summaryHtml =
      '<div class="company-summary">' +
        '<div class="company-info">' +
          '<span class="company-kicker">Empresa consultada · CNPJ ' + escapeHtml(maskCnpj(data.cnpj || "")) + "</span>" +
          '<h2 class="company-name">' + escapeHtml(data.nome || data.razao_social || "Empresa") + "</h2>" +
          '<p class="company-cnae"><strong>CNAE principal:</strong> ' + escapeHtml(cnaeText) + "</p>" +
        "</div>" +
        '<div class="company-stat">' +
          '<span class="stat-number">' + total.toLocaleString("pt-BR") + "</span>" +
          '<span class="stat-label">' + (total === 1 ? "edital aberto no PNCP" : "editais abertos no PNCP") + "</span>" +
          '<a class="stat-cta" href="#lista-espera">Receber às 07:00 →</a>' +
        "</div>" +
      "</div>";

    if (total === 0 || state.items.length === 0) {
      resultado.innerHTML =
        summaryHtml +
        '<div class="empty-state">' +
          "<p><strong>Nenhuma licitação aberta encontrada hoje para este CNAE.</strong></p>" +
          "<p>Entre na lista de espera abaixo para ser avisado automaticamente às 07:00 assim que surgir um edital compatível.</p>" +
          '<a class="btn btn-primary" href="#lista-espera">Entrar na lista de espera</a>' +
        "</div>";
      return;
    }

    const filterBarHtml =
      '<div class="filters-bar" role="region" aria-label="Filtros rápidos dos resultados">' +
        '<div class="filter-group filter-search">' +
          '<label class="sr-only" for="filtro-busca">Buscar por palavra-chave no objeto</label>' +
          '<svg class="filter-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>' +
          '<input id="filtro-busca" type="search" placeholder="Buscar por palavra-chave no objeto ou órgão…">' +
        "</div>" +
        '<div class="filter-group">' +
          '<label class="sr-only" for="filtro-uf">Filtrar por estado (UF)</label>' +
          '<select id="filtro-uf">' +
            '<option value="">Todos os estados (UF)</option>' +
            ufOptions +
          "</select>" +
        "</div>" +
        '<div class="filter-group">' +
          '<label class="sr-only" for="filtro-ordem">Ordenar editais</label>' +
          '<select id="filtro-ordem">' +
            '<option value="relevancia">Ordenar: Mais relevante</option>' +
            '<option value="prazo">Ordenar: Menor prazo</option>' +
            '<option value="valor">Ordenar: Maior valor</option>' +
          "</select>" +
        "</div>" +
      "</div>" +
      '<div class="results-toolbar">' +
        '<p class="results-count" id="resultados-contagem"></p>' +
        '<button type="button" class="link-btn-sm" id="btn-limpar-filtros" hidden>Limpar filtros</button>' +
      "</div>" +
      '<div class="editais-grid" id="resultados-lista"></div>' +
      '<div class="results-more" id="resultados-mais"></div>';

    resultado.innerHTML = summaryHtml + filterBarHtml;

    const ufSel = document.getElementById("filtro-uf");
    const qInput = document.getElementById("filtro-busca");
    const sortSel = document.getElementById("filtro-ordem");
    const clearBtn = document.getElementById("btn-limpar-filtros");

    if (ufSel) {
      ufSel.addEventListener("change", () => {
        state.uf = ufSel.value;
        state.visible = PAGE_SIZE;
        updateResultsList();
      });
    }
    if (qInput) {
      qInput.addEventListener("input", () => {
        state.query = qInput.value;
        state.visible = PAGE_SIZE;
        updateResultsList();
      });
    }
    if (sortSel) {
      sortSel.addEventListener("change", () => {
        state.sort = sortSel.value;
        state.visible = PAGE_SIZE;
        updateResultsList();
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener("click", resetFilters);
    }

    updateResultsList();
  }

  async function runConsulta(rawCnpj) {
    const cnpj = onlyDigits(rawCnpj);
    if (!isValidCnpj(cnpj)) {
      resultado.innerHTML =
        '<div class="alert alert-error" role="alert">CNPJ inválido. Confira os 14 dígitos e tente novamente.</div>';
      return;
    }

    if (btnConsultar) btnConsultar.disabled = true;
    resultado.innerHTML = renderLoading();

    try {
      const res = await fetch("/api/consulta?cnpj=" + encodeURIComponent(cnpj));
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        resultado.innerHTML =
          '<div class="alert alert-error" role="alert">' +
          escapeHtml(data.erro || "Não foi possível consultar este CNPJ agora.") +
          "</div>";
        return;
      }

      if (wlCnpj) {
        wlCnpj.value = maskCnpj(cnpj);
      }
      renderResultShell(data);
    } catch {
      resultado.innerHTML =
        '<div class="alert alert-error" role="alert">Erro de conexão ao consultar o PNCP. Tente novamente em instantes.</div>';
    } finally {
      if (btnConsultar) btnConsultar.disabled = false;
    }
  }

  if (formConsulta && inputConsulta && resultado) {
    formConsulta.addEventListener("submit", (ev) => {
      ev.preventDefault();
      runConsulta(inputConsulta.value);
    });
  }

  if (btnExemplo && inputConsulta) {
    btnExemplo.addEventListener("click", () => {
      inputConsulta.value = maskCnpj(EXEMPLO_CNPJ);
      runConsulta(EXEMPLO_CNPJ);
    });
  }

  if (formWaitlist && wlFeedback) {
    formWaitlist.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      wlFeedback.innerHTML = "";

      const nome = (document.getElementById("wl-nome")?.value || "").trim();
      const email = (document.getElementById("wl-email")?.value || "").trim();
      const whatsapp = (wlWhatsapp?.value || "").trim();
      const cnpj = wlCnpj?.value || "";
      const aceite = Boolean(document.getElementById("wl-aceite")?.checked);

      if (nome.length < 2) {
        wlFeedback.innerHTML = '<div class="alert alert-error" role="alert">Informe seu nome completo.</div>';
        return;
      }
      if (!email || !email.includes("@")) {
        wlFeedback.innerHTML = '<div class="alert alert-error" role="alert">Informe um e-mail válido.</div>';
        return;
      }
      if (!isValidCnpj(cnpj)) {
        wlFeedback.innerHTML = '<div class="alert alert-error" role="alert">Informe um CNPJ válido (14 dígitos).</div>';
        return;
      }
      if (!aceite) {
        wlFeedback.innerHTML = '<div class="alert alert-error" role="alert">Marque o aceite da Política de Privacidade para continuar.</div>';
        return;
      }

      if (btnWaitlist) {
        btnWaitlist.disabled = true;
        btnWaitlist.textContent = "Salvando cadastro…";
      }

      try {
        const res = await fetch("/api/waitlist", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            nome,
            email,
            whatsapp,
            cnpj: onlyDigits(cnpj),
            aceite_privacidade: true,
          }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          wlFeedback.innerHTML =
            '<div class="alert alert-error" role="alert">' +
            escapeHtml(data.erro || "Não foi possível salvar seu cadastro.") +
            "</div>";
          return;
        }
        wlFeedback.innerHTML =
          '<div class="alert alert-ok" role="status">' +
            "<strong>Cadastro confirmado na lista de espera!</strong> Você receberá os alertas gratuitos do beta em <strong>" +
            escapeHtml(email) +
            "</strong> nos dias úteis às 07:00 (Brasília), somente nos dias com licitações do seu ramo." +
          "</div>";
      } catch {
        wlFeedback.innerHTML = '<div class="alert alert-error" role="alert">Erro de conexão. Tente novamente.</div>';
      } finally {
        if (btnWaitlist) {
          btnWaitlist.disabled = false;
          btnWaitlist.textContent = "Entrar na lista de espera";
        }
      }
    });
  }

  const qCnpj = new URLSearchParams(window.location.search).get("cnpj");
  if (qCnpj && inputConsulta && isValidCnpj(qCnpj)) {
    inputConsulta.value = maskCnpj(qCnpj);
    runConsulta(qCnpj);
  }

  fetch("/api/vitrine").then((r) => (r.ok ? r.json() : null)).then((v) => {
    if (!v) return;
    const lc = document.getElementById("live-count");
    if (lc && v.abertas > 0) {
      document.getElementById("live-count-n").textContent = Number(v.abertas).toLocaleString("pt-BR");
      lc.hidden = false;
    }
    const grid = document.getElementById("vitrine-grid");
    const sec = document.getElementById("vitrine");
    if (!grid) return;
    if (!v.destaques || !v.destaques.length) { if (sec) sec.hidden = true; return; }
    grid.innerHTML = v.destaques.map((d) =>
      '<article class="vitrine-card">' +
        '<div class="edital-badges"><span class="pill pill-motivo">' + escapeHtml(d.ramo) + '</span>' +
        (d.uf ? '<span class="pill pill-uf">' + escapeHtml(d.uf) + '</span>' : '') + '</div>' +
        '<p class="vitrine-obj">' + escapeHtml(d.objeto) + '</p>' +
        '<p class="vitrine-org">' + escapeHtml(d.orgao) + (d.uf ? ' · ' + escapeHtml(d.uf) : '') + '</p>' +
        '<div class="vitrine-foot"><span class="pill pill-valor">' + escapeHtml(d.valor) + '</span>' +
        '<span class="pill pill-prazo">Prazo: ' + escapeHtml(d.prazo) + '</span></div>' +
        (safeHttpUrl(d.pncp_url) ? '<a class="btn-card-link" href="' + escapeHtml(safeHttpUrl(d.pncp_url)) + '" target="_blank" rel="noopener noreferrer"><span>Ver edital no PNCP</span><span aria-hidden="true">→</span></a>' : '') +
      '</article>').join("");
  }).catch(() => {});

  document.querySelectorAll(".faq-trigger").forEach((btn) => {
    btn.addEventListener("click", () => {
      const item = btn.closest(".faq-item");
      if (!item) return;
      const open = item.classList.toggle("is-open");
      btn.setAttribute("aria-expanded", open ? "true" : "false");
    });
  });
})();
