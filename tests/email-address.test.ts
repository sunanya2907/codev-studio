// One plain email address (lib/email-address.ts), and the code email through the real nodemailer (lib/email-verify.ts).
// nodemailer reads a "to" text as a list, so the studio must never hand it anything but one address. The mail tests use a
// tiny SMTP server on 127.0.0.1: nothing leaves this computer.
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_EMAIL_LENGTH, isPlainEmail } from "@/lib/email-address";
import { sendVerificationEmail } from "@/lib/email-verify";

describe("isPlainEmail: one plain address only", () => {
  it.each([
    "a@b.co",
    "first.last+tag@mail.example.co.in",
    "o'brien@example.ie",
    "user_name-1@sub-domain.example.com",
    "x@xn--h2brj9c.xn--h2brj9c",
    "उपयोगकर्ता@उदाहरण.भारत",
    "müller@bücher.de",
    `${"a".repeat(64)}@example.com`,
  ])("accepts %s", (address) => {
    expect(isPlainEmail(address)).toBe(true);
  });

  it.each([
    "",
    "plain",
    "@example.com",
    "a@",
    "a@example",
    "a@@example.com",
    "a@b@example.com",
    ".a@example.com",
    "a.@example.com",
    "a..b@example.com",
    "a@.example.com",
    "a@example..com",
    "a@example.com.",
    "a@-example.com",
    "a@example-.com",
    "a@1.2.3.4",
    "a@[1.2.3.4]",
    // the forms nodemailer reads as several recipients or as extra text
    "a@example.com,b@example.com",
    "a@example.com, b@example.com",
    "a@example.com;b@example.com",
    "Name <a@example.com>",
    "<a@example.com>",
    "a@example.com (note)",
    "a(note)@example.com",
    '"a b"@example.com',
    '"a,b"@example.com',
    "team: a@example.com;",
    "a:b@example.com",
    "a b@example.com",
    "a@example.com\nb@example.com",
    "a\t@example.com",
    "a\\b@example.com",
    `${"a".repeat(65)}@example.com`,
    `a@${"b".repeat(64)}.com`,
  ])("refuses %j", (address) => {
    expect(isPlainEmail(address)).toBe(false);
  });

  it("refuses what is not text, and nothing longer than a real address", () => {
    for (const v of [42, null, undefined, {}, ["a@example.com"]]) expect(isPlainEmail(v)).toBe(false);
    expect(MAX_EMAIL_LENGTH).toBe(254);
    const longest = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(58)}.in`;
    const tooLong = `${"a".repeat(64)}@${"b".repeat(63)}.${"c".repeat(63)}.${"d".repeat(59)}.in`;
    expect([longest.length, tooLong.length]).toEqual([254, 255]);
    expect(isPlainEmail(longest)).toBe(true);
    expect(isPlainEmail(tooLong)).toBe(false);
  });
});

/** A tiny SMTP server on 127.0.0.1 that accepts every message and records who it was for. */
async function fakeSmtp() {
  const mails: { recipients: string[]; data: string }[] = [];
  let connections = 0;
  const server = net.createServer((socket) => {
    connections++;
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    let buffer = "";
    let inData = false;
    let current = { recipients: [] as string[], data: "" };
    const reply = (line: string) => socket.write(`${line}\r\n`);
    reply("220 fake.test ESMTP");
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (let end = buffer.indexOf("\r\n"); end >= 0; end = buffer.indexOf("\r\n")) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            mails.push(current);
            current = { recipients: [], data: "" };
            reply("250 queued");
          } else current.data += `${line.startsWith("..") ? line.slice(1) : line}\n`;
          continue;
        }
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO" || verb === "HELO") reply("250 fake.test");
        else if (verb === "MAIL" || verb === "RSET" || verb === "NOOP") reply("250 ok");
        else if (verb === "RCPT") {
          current.recipients.push(line.replace(/^RCPT TO:\s*/i, ""));
          reply("250 ok");
        } else if (verb === "DATA") {
          inData = true;
          reply("354 go on");
        } else if (verb === "QUIT") {
          reply("221 bye");
          socket.end();
        } else reply("502 not here");
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  return {
    url: `smtp://127.0.0.1:${port}`,
    mails,
    connections: () => connections,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("the code email, through nodemailer to a local test mail server", () => {
  let smtp: Awaited<ReturnType<typeof fakeSmtp>> | null = null;
  const useServer = async () => {
    smtp = await fakeSmtp();
    vi.stubEnv("EMAIL_SERVER", smtp.url);
    vi.stubEnv("EMAIL_FROM", "Build_Core <codes@example.com>");
    return smtp;
  };
  afterEach(async () => {
    vi.unstubAllEnvs();
    await smtp?.close();
    smtp = null;
  });

  it("goes to exactly the one address, with the code", async () => {
    const server = await useServer();
    await sendVerificationEmail("person@example.com", "123456");
    expect(server.mails).toHaveLength(1);
    expect(server.mails[0].recipients).toEqual(["<person@example.com>"]);
    expect(server.mails[0].data).toContain("123 456");
  });

  it.each(["person@example.com, other@example.com", "Person <person@example.com>", "team: a@example.com, b@example.com;"])(
    "is not sent at all to %j",
    async (to) => {
      const server = await useServer();
      await expect(sendVerificationEmail(to, "123456")).rejects.toThrow(/not one plain address/);
      expect(server.connections()).toBe(0);
    },
  );
});

describe("nodemailer reads EMAIL_SERVER the way the README writes it", () => {
  it("smtps, with an @ in the user name written as %40", async () => {
    const nodemailer = (await import("nodemailer")).default;
    const mail = nodemailer.createTransport("smtps://yourname%40gmail.com:app%3Apassword@smtp.gmail.com:465") as unknown as {
      transporter: { options: Record<string, unknown> };
    };
    expect(mail.transporter.options).toMatchObject({
      host: "smtp.gmail.com",
      port: 465,
      secure: true,
      auth: { user: "yourname@gmail.com", pass: "app:password" },
    });
  });
});
