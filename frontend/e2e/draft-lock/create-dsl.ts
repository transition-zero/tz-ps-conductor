import type { APIRequestContext, Page } from "@playwright/test";
import { Dsl } from "./dsl";
import { WebDriver } from "./web-driver";

export const createDsl = (page: Page, request: APIRequestContext) =>
	new Dsl(new WebDriver(page, request));
