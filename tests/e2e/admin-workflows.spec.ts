import { expect, test } from "@playwright/test";

test("dragging products saves the order of active tabs", async ({ page }) => {
  const first = { id: "first", code: "first", name: "First", status: "active" };
  const hidden = {
    id: "hidden",
    code: "hidden",
    name: "Hidden",
    status: "disabled",
  };
  const last = { id: "last", code: "last", name: "Last", status: "active" };
  let products = [first, hidden, last];
  let saveAttempts = 0;
  await page.route("**/auth/admin/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        mode: "oidc",
        oidcEnabled: true,
        devEnabled: false,
      },
    }),
  );
  await page.route("**/api/v1/admin/me", (route) =>
    route.fulfill({
      json: {
        roles: ["admin"],
        permissions: ["catalog:read", "catalog:write"],
      },
    }),
  );
  await page.route("**/api/v1/admin/catalog", (route) =>
    route.fulfill({ json: { products } }),
  );
  await page.route("**/api/v1/admin/products/reorder", async (route) => {
    expect(route.request().method()).toBe("POST");
    const { productIds } = route.request().postDataJSON();
    expect(productIds).toEqual(["last", "first", "hidden"]);
    saveAttempts += 1;
    if (saveAttempts === 1) {
      await route.fulfill({ status: 500, json: {} });
      return;
    }
    products = [last, first, hidden];
    await route.fulfill({ json: { productIds } });
  });

  await page.goto("/admin/products");
  const tabs = page.locator("header nav").getByRole("link");
  const tableProducts = page.getByRole("cell", {
    name: /^(First|Hidden|Last) Скопировать$/,
  });
  await expect(tabs).toHaveText(["Администрирование", "First", "Last"]);
  await expect(tableProducts).toHaveText(["First", "Hidden", "Last"]);

  const source = page.getByRole("button", { name: "Переместить Last" });
  const target = page.getByRole("button", { name: "Переместить First" });
  await expect(source).toHaveAccessibleDescription(/Нажмите пробел/);

  async function moveLastToFirst() {
    await source.hover();
    await target.hover();
    const start = (await source.boundingBox())!;
    const end = (await target.boundingBox())!;
    await page.mouse.move(
      start.x + start.width / 2,
      start.y + start.height / 2,
    );
    await page.mouse.down();
    await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, {
      steps: 20,
    });
    await expect(tableProducts).toHaveText(["Last", "First", "Hidden"]);
  }

  await moveLastToFirst();
  await page.mouse.move(1, 1, { steps: 12 });
  await page.mouse.up();
  await expect(tableProducts).toHaveText(["First", "Hidden", "Last"]);
  expect(saveAttempts).toBe(0);

  await moveLastToFirst();
  await page.mouse.up();
  await expect(
    page.getByText("Не удалось сохранить порядок продуктов.", { exact: true }),
  ).toBeVisible();
  await expect(tabs).toHaveText(["Администрирование", "First", "Last"]);
  await expect(tableProducts).toHaveText(["First", "Hidden", "Last"]);

  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/v1/admin/products/reorder") &&
      response.ok(),
    { timeout: 10000 },
  );
  await moveLastToFirst();
  await page.mouse.up();
  await saved;
  await expect(tabs).toHaveText(["Администрирование", "Last", "First"]);
  await expect(tableProducts).toHaveText(["Last", "First", "Hidden"]);

  await page.reload();
  await expect(tabs).toHaveText(["Администрирование", "Last", "First"]);
  await expect(tableProducts).toHaveText(["Last", "First", "Hidden"]);
});

test("product customer links to a filtered usage journal with server pagination", async ({
  page,
}) => {
  const productId = "019a85e0-1111-7111-8111-111111111111";
  const accountId = "019a85e0-2222-7222-8222-222222222222";
  const customerUrl = `/admin/products/${productId}/accounts/${accountId}`;
  const occurredAt = new Date().toISOString();
  await page.route("**/auth/admin/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        mode: "oidc",
        oidcEnabled: true,
        devEnabled: false,
      },
    }),
  );
  await page.route("**/api/v1/admin/catalog", (route) =>
    route.fulfill({
      json: {
        products: [
          { id: productId, code: "usage", name: "Usage", status: "active" },
        ],
      },
    }),
  );
  await page.route("**/api/v1/admin/me", (route) =>
    route.fulfill({
      json: {
        identityId: "staff",
        displayName: "Test Analyst",
        roles: ["analyst"],
        permissions: ["analytics:read", "customers:read", "catalog:read"],
      },
    }),
  );
  await page.route("**/api/v1/admin/margin*", (route) =>
    route.fulfill({ json: [] }),
  );
  await page.route(`**/api/v1/admin/accounts/${accountId}`, (route) =>
    route.fulfill({
      json: {
        id: accountId,
        email: "customer@example.test",
        kind: "personal",
        status: "active",
      },
    }),
  );
  const usageRequests: URLSearchParams[] = [];
  await page.route("**/api/v1/admin/usage?*", (route) => {
    const query = new URL(route.request().url()).searchParams;
    usageRequests.push(query);
    const count = query.has("beforeId") ? 1 : Number(query.get("limit"));
    return route.fulfill({
      json: Array.from({ length: count }, (_, index) => ({
        id: query.has("beforeId") ? "last-event" : `event-${index}`,
        accountId,
        productId,
        occurredAt,
        status: "ok",
        provider: "openrouter",
        model: query.has("beforeId") ? "next-page-model" : "first-page-model",
        inputTokens: "200",
        outputTokens: "300",
        valueNanos: "100000000",
        costNanos: "20000000",
        marginNanos: "80000000",
      })),
    });
  });

  await page.goto(customerUrl);
  await expect(
    page.getByRole("heading", { name: "Последние запросы" }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "first-page-model" }),
  ).toHaveCount(15);
  await page.getByRole("link", { name: "Вся история и статистика" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/analytics\\?tab=usage&accountId=${accountId}`),
  );
  await expect(
    page.getByRole("tab", { name: "Журнал запросов" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect(page.getByPlaceholder("UUID аккаунта")).toHaveValue(accountId);
  await expect(
    page.getByRole("columnheader", { name: "Расчётная выручка, USD" }),
  ).toBeVisible();
  await expect(
    page.getByRole("cell", { name: "first-page-model" }),
  ).toHaveCount(50);

  await page.getByRole("button", { name: "Следующая страница" }).click();
  await expect(
    page.getByRole("cell", { name: "next-page-model" }),
  ).toBeVisible();
  expect(Object.fromEntries(usageRequests.at(-1)!)).toEqual({
    productId,
    accountId,
    limit: "51",
    before: occurredAt,
    beforeId: "event-49",
  });
});

test("published bundle products are disabled while draft products can be changed", async ({
  page,
}) => {
  const products = ["First", "Second", "Third"].map((name) => ({
    id: name.toLowerCase(),
    code: name.toLowerCase(),
    name,
    status: "active",
  }));
  const plans = ["published", "draft"].map((id) => ({
    id,
    code: id,
    name: `Bundle ${id}`,
    kind: "bundle",
    productScope: ["first", "second"],
    sortOrder: 5,
    visibility: "public",
  }));

  await page.route("**/auth/admin/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        mode: "oidc",
        oidcEnabled: true,
        devEnabled: false,
      },
    }),
  );
  await page.route("**/api/v1/admin/me", (route) =>
    route.fulfill({
      json: {
        identityId: "staff",
        roles: ["owner"],
        permissions: ["catalog:read", "catalog:write"],
      },
    }),
  );
  await page.route("**/api/v1/admin/catalog", (route) =>
    route.fulfill({
      json: {
        products,
        plans,
        versions: [
          {
            id: "version",
            planId: "published",
            version: 1,
            publishedAt: "2026-10-01T00:00:00.000Z",
            effectiveFrom: "2026-10-01T00:00:00.000Z",
          },
        ],
      },
    }),
  );

  await page.goto("/admin/bundles");
  const headers = page.getByRole("columnheader");
  await expect(headers.nth(-2)).toHaveText("Порядок на витрине");
  await expect(headers.last()).toHaveText("Действия");

  await page.goto("/admin/bundles/published");
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByText("Порядок на витрине", { exact: true }),
  ).toBeVisible();
  await expect(
    dialog.getByText(
      /Состав продуктов нельзя изменить после публикации версии/,
    ),
  ).toBeVisible();
  await expect(dialog.getByRole("checkbox").first()).toBeDisabled();

  await page.goto("/admin/bundles/draft");
  await page
    .getByRole("button", { name: "Редактировать", exact: true })
    .click();
  const thirdProduct = dialog
    .locator("label")
    .filter({ hasText: "Third" })
    .getByRole("checkbox");
  await expect(thirdProduct).toBeEnabled();
  await thirdProduct.click();
  await expect(thirdProduct).toBeChecked();
});

test("customer actions and session diagnostics are available on demand", async ({
  page,
}) => {
  await page.route("**/auth/admin/session", (route) =>
    route.fulfill({
      json: {
        authenticated: true,
        mode: "oidc",
        oidcEnabled: true,
        devEnabled: false,
      },
    }),
  );
  await page.route("**/api/v1/admin/catalog", (route) =>
    route.fulfill({ json: { products: [] } }),
  );
  await page.route("**/api/v1/admin/me", (route) =>
    route.fulfill({
      json: {
        identityId: "staff",
        displayName: "Test Admin",
        email: "admin@example.test",
        roles: ["owner"],
        permissions: [
          "catalog:read",
          "customers:read",
          "customers:write",
          "staff:read",
          "staff:manage",
        ],
      },
    }),
  );
  const customerId = "019a85e0-2222-7222-8222-222222222222";
  let staffRoles = 1;
  await page.route(`**/api/v1/admin/accounts/${customerId}`, (route) =>
    route.fulfill({
      json: {
        id: customerId,
        email: "customer@example.test",
        kind: "personal",
        status: "active",
        ownerIdentityId: "customer",
        owner: {
          displayName: "Test Customer",
          _count: { staffRoles },
          bindings: [
            {
              id: "binding",
              issuer: "https://issuer.example.test",
              subject: "customer-subject",
            },
          ],
        },
      },
    }),
  );

  await page.goto(`/admin/accounts/${customerId}`);
  await expect(
    page.getByRole("link", { name: "Сотрудник", exact: true }),
  ).toHaveAttribute("href", "/admin/staff/customer");
  await expect(
    page.getByText("customer-subject", { exact: true }),
  ).toBeHidden();
  await page.getByText("Техническая информация", { exact: true }).click();
  await expect(
    page.getByText("customer-subject", { exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Действия", exact: true }).click();
  await page.getByRole("menuitem", { name: "Обезличить" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();

  staffRoles = 0;
  await page.reload();
  await page.getByRole("button", { name: "Действия", exact: true }).click();
  await expect(
    page.getByRole("menuitem", { name: "Назначить роли сотрудника" }),
  ).toHaveAttribute("href", "/admin/staff/customer");

  await page.goto("/admin/settings");
  await expect(
    page.getByRole("heading", { name: "Сеанс", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("admin@example.test")).toBeVisible();
  const reload = page.getByRole("button", {
    name: "Перезагрузить кэш справочников",
  });
  await expect(reload).toBeHidden();
  await page.getByText("Диагностика", { exact: true }).click();
  await expect(reload).toBeVisible();
});
