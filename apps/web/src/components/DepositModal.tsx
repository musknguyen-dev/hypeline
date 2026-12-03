import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PublicKey, SystemProgram, Transaction, LAMPORTS_PER_SOL } from "@solana/web3.js";
import { toast } from "sonner";
import { ArrowDownToLine, Copy, Gift, Info, Send } from "lucide-react";
import { solscanTx } from "@hypeline/shared";
import { useAccount } from "../lib/account";
import { api, ApiError } from "../lib/api";
import { closeDeposit, useDepositOpen, type DepositConfig } from "../lib/deposit";
import { txErrorMessage } from "../lib/solana";
import { fmtUsd, shortAddr } from "../lib/format";
import { Button, cx, Modal, Tabs } from "./ui";

type Tab = "sol" | "free" | "transfer";
/** SOL kept back for transaction fees and token-account rent. */
const FEE_BUFFER = 0.01;
const PENDING_KEY = "hl-pending-deposits";

const pending = {
  list: (): string[] => {
    try {
      return JSON.parse(localStorage.getItem(PENDING_KEY) || "[]");
    } catch {
      return [];
    }
  },
  add(sig: string) {
    localStorage.setItem(PENDING_KEY, JSON.stringify([...new Set([...pending.list(), sig])]));
  },
  remove(sig: string) {
    localStorage.setItem(PENDING_KEY, JSON.stringify(pending.list().filter((s) => s !== sig)));
  },
};

type Credit = { ok: true; status: "paid" | "refunded"; usdc?: number; sol?: number; reason?: string; tx: string };

/** Ask the server to credit a SOL deposit; it is idempotent per signature, so retrying is always safe. */
async function credit(signature: string): Promise<Credit> {
  let last: unknown;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await api<Credit>("/deposit/sol", { method: "POST", json: { signature } });
      pending.remove(signature);
      return r;
    } catch (e) {
      last = e;
      // 409: another request is crediting it right now; 5xx / network: transient — wait and retry
      if (e instanceof ApiError && e.status < 500 && e.status !== 409) {
        pending.remove(signature);
        throw e;
      }
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
  throw last;
}

export function DepositModal() {
  const open = useDepositOpen();
  const { t } = useTranslation();
  return (
    <Modal open={open} onClose={closeDeposit} title={t("deposit.title")}>
      {open && <DepositBody />}
    </Modal>
  );
}

function DepositBody() {
  const { t } = useTranslation();
  const acc = useAccount();
  const qc = useQueryClient();
  const [tab, setTab] = useState<Tab>("sol");
  const cfg = useQuery({
    queryKey: ["deposit-config", acc.user?.wallet ?? null],
    queryFn: () => api<DepositConfig>("/deposit/config"),
    refetchInterval: 30_000,
  });

  const done = useCallback(() => {
    void acc.refreshBalances();
    void qc.invalidateQueries({ queryKey: ["deposit-config"] });
  }, [acc, qc]);

  // finish any deposit whose SOL was sent but not yet credited (tab closed, network drop…)
  useEffect(() => {
    if (!acc.user) return;
    for (const sig of pending.list()) {
      void credit(sig)
        .then((r) => {
          if (r.status === "paid") toast.success(t("deposit.credited", { amount: fmtUsd(r.usdc ?? 0) }));
          done();
        })
        .catch(() => {});
    }
  }, [acc.user]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!acc.address) {
    return (
      <div className="space-y-3 text-sm text-fg-2">
        <p>{t("deposit.connectFirst")}</p>
        <Button className="w-full" onClick={acc.openConnect}>
          {t("account.connect")}
        </Button>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-4 flex items-center justify-between rounded-2xl bg-surface-2 px-4 py-3">
        <div>
          <div className="text-[11px] font-semibold text-fg-3">{t("nav.cash")}</div>
          <div className="text-xl font-extrabold tabular">{acc.balances ? `$${fmtUsd(acc.balances.usdc)}` : "…"}</div>
        </div>
        <div className="text-right">
          <div className="text-[11px] font-semibold text-fg-3">SOL</div>
          <div className="text-sm font-bold tabular">{acc.balances ? acc.balances.sol.toFixed(3) : "…"}</div>
        </div>
      </div>

      <Tabs
        className="mb-4"
        value={tab}
        onChange={setTab}
        items={[
          { value: "sol", label: t("deposit.tabSol") },
          { value: "free", label: t("deposit.tabFree") },
          { value: "transfer", label: t("deposit.tabTransfer") },
        ]}
      />

      {tab === "sol" && <SolTab cfg={cfg.data} onDone={done} />}
      {tab === "free" && <FreeTab cfg={cfg.data} onDone={done} />}
      {tab === "transfer" && <TransferTab cfg={cfg.data} />}

      <p className="mt-4 flex items-start gap-1.5 text-[11px] leading-4 text-fg-3">
        <Info className="mt-px size-3 shrink-0" />
        {t("deposit.devnetNote")}
      </p>
    </div>
  );
}

function SolTab({ cfg, onDone }: { cfg?: DepositConfig; onDone: () => void }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  if (!cfg) return <div className="h-40 animate-pulse rounded-2xl bg-surface-2" />;

  const sol = Number(amount) || 0;
  const walletMax = Math.max(0, Math.floor(((acc.balances?.sol ?? 0) - FEE_BUFFER) * 1000) / 1000);
  const max = Math.min(cfg.maxSol, walletMax);
  const get = Math.floor(sol * cfg.usdcPerSol * 100) / 100;
  let error = "";
  if (cfg.maxSol < cfg.minSol) error = t("deposit.treasuryEmpty");
  else if (sol > 0 && sol < cfg.minSol) error = t("deposit.min", { v: cfg.minSol });
  else if (sol > cfg.maxSol) error = t("deposit.max", { v: cfg.maxSol });
  else if (sol > walletMax) error = t("deposit.notEnoughSol");

  const submit = async () => {
    if (!(await acc.ensureSignedIn())) return;
    setBusy(true);
    const id = toast.loading(t("deposit.sending"));
    let sig = "";
    try {
      const tx = new Transaction().add(
        SystemProgram.transfer({ fromPubkey: acc.publicKey!, toPubkey: new PublicKey(cfg.treasury), lamports: Math.round(sol * LAMPORTS_PER_SOL) }),
      );
      sig = await acc.sendTx(tx);
      pending.add(sig);
      toast.loading(t("deposit.crediting"), { id });
      const r = await credit(sig);
      const view = { label: t("common.viewTx"), onClick: () => window.open(solscanTx(r.tx), "_blank") };
      if (r.status === "paid") toast.success(t("deposit.credited", { amount: fmtUsd(r.usdc ?? 0) }), { id, action: view });
      else toast.warning(t("deposit.refunded", { sol: r.sol }), { id, action: view });
      setAmount("");
    } catch (e) {
      const msg = e instanceof ApiError ? t(`deposit.errors.${e.message}`, { defaultValue: e.message }) : sig ? t("deposit.creditLater") : t(`trade.errors.${txErrorMessage(e)}`, { defaultValue: txErrorMessage(e) });
      toast.error(msg, { id });
    } finally {
      setBusy(false);
      onDone();
    }
  };

  return (
    <div>
      <label className="mb-1.5 block text-xs font-semibold text-fg-2">{t("deposit.youSend")}</label>
      <div className="relative mb-2">
        <input
          inputMode="decimal"
          type="number"
          min={cfg.minSol}
          step="any"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.5"
          aria-label={t("deposit.youSend")}
          className="h-12 w-full rounded-xl border border-line bg-surface-2 pl-3 pr-14 text-right text-lg font-bold tabular outline-none focus:border-accent focus:bg-surface"
        />
        <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm font-bold text-fg-3">SOL</span>
      </div>
      <div className="mb-3 flex gap-1.5">
        {[0.1, 0.25, 0.5, 1].map((v) => (
          <button key={v} disabled={v > max} onClick={() => setAmount(String(v))} className="lg lg-clear flex-1 rounded-full py-1 text-xs font-semibold text-fg-2 disabled:opacity-40">
            {v}
          </button>
        ))}
        <button disabled={max < cfg.minSol} onClick={() => setAmount(String(max))} className="lg lg-clear flex-1 rounded-full py-1 text-xs font-semibold text-accent disabled:opacity-40">
          {t("deposit.maxBtn")}
        </button>
      </div>

      <div className="mb-3 flex items-center justify-between rounded-xl bg-surface-2 px-3 py-2.5 text-sm">
        <span className="text-fg-2">{t("deposit.youGet")}</span>
        <span className="text-lg font-extrabold tabular text-yes">${fmtUsd(get)} <span className="text-xs font-semibold text-fg-3">mUSDC</span></span>
      </div>
      <div className="mb-3 flex justify-between text-[11px] text-fg-3">
        <span>{t("deposit.rate", { rate: cfg.usdcPerSol })}</span>
        <span>{t("deposit.limit", { min: cfg.minSol, max: cfg.maxSol })}</span>
      </div>

      {error && <p className="mb-2 text-xs font-semibold text-no">{error}</p>}
      <Button className="w-full" loading={busy} disabled={busy || !!error || sol <= 0} onClick={() => void submit()}>
        <ArrowDownToLine className="size-4" />
        {t("deposit.cta", { amount: fmtUsd(get) })}
      </Button>
    </div>
  );
}

function FreeTab({ cfg, onDone }: { cfg?: DepositConfig; onDone: () => void }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const [busy, setBusy] = useState(false);
  const [nowS, setNow] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    const i = setInterval(() => setNow(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(i);
  }, []);
  const wait = cfg && cfg.freeAt > nowS ? cfg.freeAt - nowS : 0;
  const hms = `${Math.floor(wait / 3600)}h ${String(Math.floor((wait % 3600) / 60)).padStart(2, "0")}m`;

  const claim = async () => {
    if (!(await acc.ensureSignedIn())) return;
    setBusy(true);
    const r = await acc.requestFunds();
    setBusy(false);
    if (r.ok) toast.success(t("account.funded"));
    else toast.error(t(`deposit.errors.${r.reason}`, { defaultValue: t("account.fundError", { reason: r.reason }) }));
    onDone();
  };

  return (
    <div className="text-center">
      <div className="mx-auto mb-3 grid size-14 place-items-center rounded-2xl bg-accent/10 text-accent">
        <Gift className="size-7" />
      </div>
      <p className="mb-1 text-lg font-extrabold">{t("deposit.freeTitle", { amount: cfg?.freeAmount ?? 25 })}</p>
      <p className="mb-4 text-sm text-fg-2">{t("deposit.freeSub")}</p>
      <Button className="w-full" variant="secondary" loading={busy} disabled={busy || wait > 0} onClick={() => void claim()}>
        {wait > 0 ? t("deposit.freeWait", { time: hms }) : t("deposit.freeCta")}
      </Button>
    </div>
  );
}

function TransferTab({ cfg }: { cfg?: DepositConfig }) {
  const { t } = useTranslation();
  const acc = useAccount();
  const copy = (v: string) => {
    void navigator.clipboard.writeText(v);
    toast.success(t("account.copied"));
  };
  const Row = ({ label, value }: { label: string; value: string }) => (
    <div className="mb-2 rounded-xl bg-surface-2 px-3 py-2.5">
      <div className="mb-0.5 text-[11px] font-semibold text-fg-3">{label}</div>
      <button onClick={() => copy(value)} className="flex w-full items-center gap-2 text-left">
        <span className="min-w-0 flex-1 break-all font-mono text-[13px] font-semibold">{value}</span>
        <Copy className="size-4 shrink-0 text-fg-3" />
      </button>
    </div>
  );
  return (
    <div>
      <p className="mb-3 flex items-start gap-2 text-sm text-fg-2">
        <Send className="mt-0.5 size-4 shrink-0 text-accent" />
        {t("deposit.transferSub")}
      </p>
      <Row label={t("deposit.yourAddress")} value={acc.address!} />
      {cfg && <Row label={t("deposit.tokenMint")} value={cfg.mint} />}
      <p className={cx("text-[11px] text-fg-3")}>{t("deposit.transferNote", { addr: shortAddr(acc.address!) })}</p>
    </div>
  );
}
