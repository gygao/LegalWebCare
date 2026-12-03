(() => {
  // Mobile navigation toggle
  const menuToggle = document.getElementById("menuToggle");
  const mobileNav = document.getElementById("mobileNav");

  if (menuToggle && mobileNav) {
    menuToggle.addEventListener("click", () => {
      const isHidden = mobileNav.classList.toggle("hidden");
      menuToggle.setAttribute("aria-expanded", String(!isHidden));
    });

    mobileNav.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        mobileNav.classList.add("hidden");
        menuToggle.setAttribute("aria-expanded", "false");
      });
    });
  }

  // Toast helper
  const toast = document.getElementById("toast");
  function showToast(message) {
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(window.__toastTimer);
    window.__toastTimer = setTimeout(() => toast.classList.remove("show"), 2400);
  }

  // Copy email button
  const copyEmailBtn = document.getElementById("copyEmailBtn");
  const directEmail = document.getElementById("directEmail");
  if (copyEmailBtn && directEmail) {
    copyEmailBtn.addEventListener("click", async () => {
      const address = directEmail.textContent.trim();
      try {
        await navigator.clipboard.writeText(address);
        showToast(`Copied ${address}`);
      } catch {
        showToast(`Email: ${address}`);
      }
    });
  }

  // Pre-select pricing tier in contact form
  const planSelect = document.getElementById("planInterest");
  document.querySelectorAll(".select-plan").forEach((btn) => {
    btn.addEventListener("click", () => {
      const plan = btn.getAttribute("data-plan");
      if (planSelect && plan) {
        planSelect.value = plan;
      }
    });
  });

  // FAQ accordion
  document.querySelectorAll(".faq-q").forEach((button) => {
    button.addEventListener("click", () => {
      const item = button.closest(".faq-item");
      const isOpen = item.classList.toggle("open");
      button.setAttribute("aria-expanded", String(isOpen));
    });
  });

  const auditForm = document.getElementById("auditForm");
  if (auditForm) {
    const submitButton = auditForm.querySelector('button[type="submit"]');
    const status = document.getElementById("formStatus");
    let lastSubmission;
    submitButton.disabled = false;

    function report(message, kind) {
      status.textContent = message;
      status.dataset.kind = kind;
    }

    auditForm.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (submitButton.disabled) return;

      const fields = new FormData(auditForm);
      const turnstileToken = fields.get("cf-turnstile-response");
      if (!turnstileToken) {
        report("Complete the security check, or use the direct email link.", "error");
        return;
      }

      const inquiry = Object.fromEntries(
        ["firmName", "email", "firmUrl", "planInterest", "message"].map(
          (name) => [name, String(fields.get(name) ?? "").trim()],
        ),
      );
      const content = JSON.stringify(inquiry);
      if (lastSubmission?.content !== content) {
        lastSubmission = { content, id: crypto.randomUUID() };
      }

      submitButton.disabled = true;
      report("Sending your request…", "pending");
      try {
        const response = await fetch(auditForm.action, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...inquiry, submissionId: lastSubmission.id, turnstileToken }),
          signal: AbortSignal.timeout(20000),
        });
        const result = await response.json();
        if (!response.ok || result.ok !== true) {
          report(result.error || "Please try again or email me directly.", "error");
          return;
        }

        auditForm.reset();
        lastSubmission = undefined;
        report("Your request was received. I’ll reply to the email you provided.", "success");
      } catch {
        report("I couldn’t confirm your submission. Please try again or email me directly.", "error");
      } finally {
        submitButton.disabled = false;
        window.turnstile?.reset(auditForm.querySelector(".cf-turnstile"));
      }
    });
  }
})();
