import type { APIRequestContext, Page } from "@playwright/test";
import { Dsl } from "./dsl";
import { WebDriver } from "./web-driver";

// A multi-tab journey runs only in a browser, so the web driver is the one driver.
export const createDsl = (page: Page, request: APIRequestContext) =>
	new Dsl(new WebDriver(page, request));
