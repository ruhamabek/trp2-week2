// Provision only with an explicitly named, dedicated bot account.
export class BotRepository {
  private static readonly provisioned = new Set<string>();
  readonly name: string;
  constructor(
    readonly owner: string,
    product: string,
    private token: string,
  ) {
    if (
      !/^[a-z0-9-]+$/i.test(owner) ||
      !/^[a-z0-9][a-z0-9._-]{0,89}$/i.test(product) ||
      !token
    )
      throw Error("Invalid GitHub bot configuration");
    this.name = "factory-" + product;
  }
  get url() {
    return "https://github.com/" + this.owner + "/" + this.name + ".git";
  }
  private async api(path: string, body?: object, allowMissing = false) {
    const r = await fetch("https://api.github.com" + path, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      headers: {
        Authorization: "Bearer " + this.token,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (allowMissing && r.status === 404) return null;
    if (!r.ok) throw Error("GitHub bot API failed HTTP " + r.status);
    return (await r.json()) as {
      login?: string;
      number?: number;
      full_name?: string;
      private?: boolean;
    };
  }
  async provision() {
    const key = this.owner + "/" + this.name;
    if (BotRepository.provisioned.has(key)) return;
    if ((await this.api("/user"))?.login !== this.owner)
      throw Error("Wrong GitHub bot identity");
    const repo =
      (await this.api(
        "/repos/" + this.owner + "/" + this.name,
        undefined,
        true,
      )) ??
      (await this.api("/user/repos", {
        name: this.name,
        private: true,
        has_issues: true,
      }));
    if (repo?.full_name !== key || !repo.private)
      throw Error("Expected a private bot repository");
    BotRepository.provisioned.add(key);
  }
  async issue(title: string, body: string) {
    const result = await this.api(
      "/repos/" + this.owner + "/" + this.name + "/issues",
      { title, body },
    );
    if (!result?.number) throw Error("GitHub issue creation failed");
    return String(result.number);
  }
  gitEnv() {
    return {
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader",
      GIT_CONFIG_VALUE_0:
        "Authorization: Basic " +
        Buffer.from("x-access-token:" + this.token).toString("base64"),
    };
  }
}
