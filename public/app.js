(function () {
  const resultado = document.getElementById("resultado");

  function onlyDigits(s) {
    return String(s).replace(/\D/g, "");
  }

  function maskCnpj(s) {
    const d = onlyDigits(s).slice(0, 14);
    let out = d.slice(0, 2);
    if (d.length > 2) out += "." + d.slice(2, 5);
    if (d.length > 5) out += "." + d.slice(5, 8);
    if (d.length > 8) out += "/" + d.slice(8, 12);
    if (d.length > 12) out += "-" + d.slice(12, 14);
    return out;
  }

  function isValidCnpj(input) {
    const d = onlyDigits(input);
    if (d.length !== 14) return false;
    if (/^(\d)\1{13}$/.test(d)) return false;
    const check = (len, weights) => {
      let sum = 0;
      for (let i = 0; i < len; i++) sum += Number(d[i]) * weights[i];
      const r = sum % 11;
      return r < 2 ? 0 : 11 - r;
    };
    return (
      check(12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[12]) &&
      check(13, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]) === Number(d[13])
    );
  }

  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function bindMask(input) {
    input.addEventListener("input", () => {
      const start = input.selectionStart;
      const before = input.value;
      input.value = maskCnpj(input.value);
      if (document.activeElement === input && start != null) {
        const delta = input.value.length - before.length;
        const pos = Math.max(0, start + delta);
        input.setSelectionRange(pos, pos);
      }
    });
  }

  function setEstado(html, tipo) {
    resultado.innerHTML = '<div class="estado' + (tipo ? " " + tipo : "") + '">' + html + "</div>";
  }

  function card(ex) {
    const orgao = escapeHtml(ex.orgao || "—");
    const uf = escapeHtml(ex.uf || "—");
    const valor = escapeHtml(ex.valor || "—");
    const prazo = escapeHtml(ex.prazo || "—");
    const motivo = escapeHtml(ex.motivo || "—");
    const objeto = escapeHtml(ex.objeto || "—");
    return (
      '<article class="card">' +
      "<h3>" + orgao + " / " + uf + "</h3>" +
      '<p class="meta">Valor: ' + valor + "</p>" +
      '<p class="meta">Prazo: ' + prazo + "</p>" +
      "<p>Motivo: " + motivo + "</p>" +
      '<p class="objeto">Objeto: ' + objeto + "</p>" +
      "</article>"
    );
  }

  function renderResultado(data) {
    const nome = escapeHtml(data.nome || data.razao_social || "");
    const fantasia = "";
    const cnae = data.cnae_principal
      ? escapeHtml(data.cnae_principal.codigo) + " — " + escapeHtml(data.cnae_principal.descricao)
      : "—";
    const total = Number(data.total) || 0;
    const exemplos = Array.isArray(data.exemplos) ? data.exemplos : [];

    if (total === 0) {
      resultado.innerHTML =
        '<div class="estado">' +
        "<p class=\"empresa\">" + nome + fantasia + "</p>" +
        '<p class="cnae">CNAE principal: ' + cnae + "</p>" +
        "<p>Nenhuma licitação aberta encontrada para este CNPJ.</p>" +
        "</div>";
      return;
    }

    const cards = exemplos.slice(0, 3).map(card).join("");
    resultado.innerHTML =
      "<p class=\"empresa\">" + nome + fantasia + "</p>" +
      '<p class="cnae">CNAE principal: ' + cnae + "</p>" +
      '<p class="total">' + total + " licitações abertas combinam com o ramo.</p>" +
      '<div class="cards">' + cards + "</div>" +
      '<div class="trancado">' +
      '<div class="fake" aria-hidden="true">' +
      '<div class="fake-line"></div><div class="fake-line short"></div>' +
      '<div class="fake-line"></div><div class="fake-line short"></div>' +
      '<div class="fake-line"></div>' +
      "</div>" +
      '<div class="capa"><a class="btn" href="/assinar?plano=mensal&amp;cnpj=' + encodeURIComponent(String(data.cnpj || "")) + '">Assinar</a></div>' +
      "</div>";
  }

  async function consultar(form) {
    const input = form.querySelector('input[name="cnpj"]');
    const botao = form.querySelector("button[type='submit']");
    const cnpj = maskCnpj(input.value);
    input.value = cnpj;

    if (!isValidCnpj(cnpj)) {
      setEstado("CNPJ inválido.", "erro");
      resultado.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }

    botao.disabled = true;
    resultado.setAttribute("aria-busy", "true");
    setEstado("Buscando licitações…");
    resultado.scrollIntoView({ behavior: "smooth", block: "start" });

    try {
      const res = await fetch("/api/consulta?cnpj=" + encodeURIComponent(cnpj));
      let data = {};
      try {
        data = await res.json();
      } catch {
        data = {};
      }
      if (res.status === 400) {
        setEstado("CNPJ inválido.", "erro");
      } else if (res.status === 404) {
        setEstado("CNPJ não encontrado.", "erro");
      } else if (res.status === 502 || res.status >= 500) {
        setEstado("BrasilAPI indisponível. Tente de novo em instantes.", "erro");
      } else if (!res.ok) {
        setEstado("Não foi possível concluir a consulta.", "erro");
      } else {
        renderResultado(data);
      }
    } catch {
      setEstado("BrasilAPI indisponível. Tente de novo em instantes.", "erro");
    } finally {
      botao.disabled = false;
      resultado.removeAttribute("aria-busy");
    }
  }

  document.querySelectorAll("form.consulta").forEach((form) => {
    const input = form.querySelector('input[name="cnpj"]');
    if (input) bindMask(input);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void consultar(form);
    });
  });

  const pre = new URLSearchParams(location.search).get("cnpj");
  const heroForm = document.querySelector('form[data-consulta="hero"]');
  if (pre && heroForm) {
    heroForm.querySelector('input[name="cnpj"]').value = maskCnpj(pre);
    void consultar(heroForm);
  }
})();
