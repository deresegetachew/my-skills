// A scene for look.html: the API it asks is mocked, and its one state is reached with a click.
interface Route { fulfill(o: { json: unknown }): Promise<void> }
interface Page { route(url: string, answer: (route: Route) => Promise<void>): Promise<void>; click(selector: string): Promise<void>; waitForSelector(selector: string): Promise<unknown> }

export async function prepare(page: Page): Promise<void> {
  await page.route("https://api.example/me", (route) => route.fulfill({ json: { name: "Dana" } }));
}

export const states = {
  "window small": async (page: Page): Promise<void> => {
    await page.waitForSelector("text=Dana"); // only the mocked answer brings this name
    await page.click(".next");
  },
};
