"use client";

import {
  type FormEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  deleteRows,
  insertRows,
  readSession,
  selectRows,
  signIn,
  signOut,
  supabaseConfigured,
  updateRows,
  type Session,
} from "@/lib/supabase";
import type { Machine, Observation, Source, Specification } from "@/lib/types";

type PageKey = "dashboard" | "machines" | "main" | "stats" | "simulator" | "sources" | "settings";
type SimulationValues = { probability: string; trials: string; spins: string };
const navigation: { key: PageKey; title: string; icon: string; group: string }[] = [
  { key: "dashboard", title: "ダッシュボード", icon: "◫", group: "ワークスペース" },
  { key: "machines", title: "機種一覧", icon: "▤", group: "ワークスペース" },
  { key: "main", title: "メイン機種", icon: "✦", group: "ワークスペース" },
  { key: "stats", title: "稼働統計", icon: "⌁", group: "分析" },
  { key: "simulator", title: "確率シミュレーター", icon: "◎", group: "分析" },
  { key: "sources", title: "情報ソース", icon: "↗", group: "データ管理" },
  { key: "settings", title: "設定・バックアップ", icon: "⚙", group: "データ管理" },
];
const sourceNames: Record<Source["source_type"], string> = {
  official: "公式情報",
  analysis: "解析情報",
  measured: "実測情報",
};
const emptyMachine = {
  machine_name: "",
  manufacturer: "",
  launch_date: "",
  machine_type: "",
  operating_status: "稼働中",
  main_category: "",
  image_url: "",
};

function today() {
  return new Date().toISOString().slice(0, 10);
}

function escapeCsv(value: unknown) {
  const text = value == null ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const source = text.replace(/^\uFEFF/, "");
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted && char === '"' && source[index + 1] === '"') {
      cell += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      row.push(cell);
      cell = "";
    } else if ((char === "\n" || char === "\r") && !quoted) {
      if (char === "\r" && source[index + 1] === "\n") index += 1;
      row.push(cell);
      if (row.some((value) => value.trim())) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  if (quoted) throw new Error("CSVの引用符が閉じられていません。");
  row.push(cell);
  if (row.some((value) => value.trim())) rows.push(row);
  return rows;
}

function downloadFile(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  URL.revokeObjectURL(url);
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 }).format(value);
}

function binomialDistribution(trials: number, chance: number) {
  const count = Math.floor(trials);
  if (count < 1 || chance <= 0 || chance > 1) return [];
  return Array.from({ length: Math.min(20, count) + 1 }, (_, hits) => {
    if (chance === 1) return { hits, probability: hits === count ? 1 : 0 };
    let logCoefficient = 0;
    for (let index = 1; index <= hits; index += 1) {
      logCoefficient += Math.log((count - index + 1) / index);
    }
    const logProbability = logCoefficient + hits * Math.log(chance) + (count - hits) * Math.log1p(-chance);
    return { hits, probability: Math.exp(logProbability) };
  });
}

function MetricCard({ label, value, note, icon }: { label: string; value: string; note: string; icon: string }) {
  return <article className="metric-card"><div className="metric-top"><span>{label}</span><span className="metric-icon">{icon}</span></div><strong>{value}</strong><small>{note}</small></article>;
}

function Chart({ values, label }: { values: number[]; label: string }) {
  if (!values.length) return <div className="empty-chart">データなし <span>出典付きの稼働データを登録すると推移を表示します</span></div>;
  const max = Math.max(...values, 1);
  const points = values.map((value, index) => `${values.length === 1 ? 50 : 8 + (index * 84) / (values.length - 1)},${86 - (value / max) * 70}`).join(" ");
  return <div className="chart-area" role="img" aria-label={label}><div className="chart-grid"><i /><i /><i /></div><svg viewBox="0 0 100 100" preserveAspectRatio="none"><polyline points={points} fill="none" stroke="#52d9f3" strokeWidth="2" vectorEffect="non-scaling-stroke" />{values.map((value, index) => <circle key={`${value}-${index}`} cx={values.length === 1 ? 50 : 8 + (index * 84) / (values.length - 1)} cy={86 - (value / max) * 70} r="1.5" fill="#52d9f3" vectorEffect="non-scaling-stroke" />)}</svg><div className="chart-labels"><span>古い記録</span><span>最新</span></div></div>;
}

function CompareChart({ values, compareValues, label }: { values: number[]; compareValues: number[]; label: string }) {
  if (!values.length) return <div className="empty-chart">データなし <span>指標と機種を選択すると表示します</span></div>;
  const maximum = Math.max(...values, ...compareValues, 1);
  const points = (series: number[]) => series.map((value, index) =>
    `${series.length === 1 ? 50 : 8 + (index * 84) / (series.length - 1)},${86 - (value / maximum) * 70}`,
  ).join(" ");
  return <div className="chart-area" role="img" aria-label={label}><div className="chart-grid"><i /><i /><i /></div><svg viewBox="0 0 100 100" preserveAspectRatio="none"><polyline points={points(values)} fill="none" stroke="#52d9f3" strokeWidth="2" vectorEffect="non-scaling-stroke" />{compareValues.length > 0 && <polyline points={points(compareValues)} fill="none" stroke="#8c9aff" strokeWidth="2" vectorEffect="non-scaling-stroke" />}</svg><div className="chart-labels"><span>記録順</span><span>{compareValues.length ? "シアン: 対象 / 紫: 比較機種" : "比較機種を選択できます"}</span></div></div>;
}

export default function Home() {
  const [session, setSession] = useState<Session | null>(null);
  const [machines, setMachines] = useState<Machine[]>([]);
  const [sources, setSources] = useState<Source[]>([]);
  const [observations, setObservations] = useState<Observation[]>([]);
  const [specifications, setSpecifications] = useState<Specification[]>([]);
  const [active, setActive] = useState<PageKey>("dashboard");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [modal, setModal] = useState<"machine" | "source" | "observation" | "specification" | null>(null);
  const [editingMachine, setEditingMachine] = useState<Machine | null>(null);
  const [editingSpecification, setEditingSpecification] = useState<Specification | null>(null);
  const [loginEmail, setLoginEmail] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [simulation, setSimulation] = useState<SimulationValues>({ probability: "", trials: "", spins: "" });
  const [savedCalculations, setSavedCalculations] = useState<{ name: string; values: SimulationValues }[]>([]);
  const [backupInterval, setBackupInterval] = useState("manual");
  const csvInput = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async (current: Session) => {
    setLoading(true);
    setError("");
    try {
      const [machineData, sourceData, observationData, specificationData] = await Promise.all([
        selectRows<Machine>("machines", current, "select=*&order=updated_at.desc"),
        selectRows<Source>("sources", current, "select=*&order=created_at.desc"),
        selectRows<Observation>("observations", current, "select=*&order=observed_at.asc"),
        selectRows<Specification>("specifications", current, "select=*"),
      ]);
      setMachines(machineData);
      setSources(sourceData);
      setObservations(observationData);
      setSpecifications(specificationData);
      const settings = await selectRows<{ key: string; value: { calculations?: { name: string; values: SimulationValues }[] } }>("user_settings", current, "select=key,value&key=eq.simulator");
      setSavedCalculations(settings[0]?.value.calculations ?? []);
      const backupSettings = await selectRows<{ key: string; value: { interval?: string } }>("user_settings", current, "select=key,value&key=eq.backup");
      setBackupInterval(backupSettings[0]?.value.interval ?? "manual");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "データの読み込みに失敗しました。");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const current = readSession();
    if (current) setSession(current);
  }, []);

  useEffect(() => {
    if (session) void refresh(session);
  }, [session, refresh]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 3200);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const filteredMachines = useMemo(() => machines.filter((machine) =>
    [machine.machine_name, machine.manufacturer, machine.machine_type, machine.main_category]
      .some((value) => value?.toLocaleLowerCase().includes(search.toLocaleLowerCase())),
  ), [machines, search]);
  const mainMachines = machines.filter((machine) => machine.main_category);
  const confirmedValues = observations.filter((item) => item.source_id);
  const monthlyData = useMemo(() => {
    const byMonth = new Map<string, number>();
    for (const item of observations) {
      const month = item.observed_at.slice(0, 7);
      byMonth.set(month, (byMonth.get(month) ?? 0) + Number(item.value));
    }
    return [...byMonth.entries()].slice(-12);
  }, [observations]);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError("");
    try {
      const next = await signIn(loginEmail, loginPassword);
      setSession(next);
      setLoginPassword("");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "ログインに失敗しました。");
    } finally {
      setLoading(false);
    }
  }

  async function saveMachine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return;
    const form = new FormData(event.currentTarget);
    const values = {
      machine_name: String(form.get("machine_name") ?? "").trim(),
      manufacturer: String(form.get("manufacturer") ?? "").trim() || null,
      launch_date: String(form.get("launch_date") ?? "") || null,
      machine_type: String(form.get("machine_type") ?? "").trim() || null,
      operating_status: String(form.get("operating_status") ?? "稼働中"),
      main_category: String(form.get("main_category") ?? "").trim() || null,
      main_reason: String(form.get("main_reason") ?? "").trim() || null,
      public_install_count: String(form.get("public_install_count") ?? "") ? Number(form.get("public_install_count")) : null,
      public_activity: String(form.get("public_activity") ?? "") ? Number(form.get("public_activity")) : null,
      install_trend: String(form.get("install_trend") ?? "").trim() || null,
      category_confirmed_on: String(form.get("category_confirmed_on") ?? "") || null,
      classification_source_id: String(form.get("classification_source_id") ?? "") || null,
      image_url: String(form.get("image_url") ?? "").trim() || null,
    };
    if (!values.machine_name) {
      setError("機種名を入力してください。");
      return;
    }
    setLoading(true);
    setError("");
    try {
      if (editingMachine) {
        await updateRows("machines", `id=eq.${editingMachine.id}`, values, session);
        const previous = {
          main_category: editingMachine.main_category,
          main_reason: editingMachine.main_reason,
          public_install_count: editingMachine.public_install_count,
          public_activity: editingMachine.public_activity,
          install_trend: editingMachine.install_trend,
          category_confirmed_on: editingMachine.category_confirmed_on,
          classification_source_id: editingMachine.classification_source_id,
        };
        const nextClassification = {
          main_category: values.main_category,
          main_reason: values.main_reason,
          public_install_count: values.public_install_count,
          public_activity: values.public_activity,
          install_trend: values.install_trend,
          category_confirmed_on: values.category_confirmed_on,
          classification_source_id: values.classification_source_id,
        };
        if (JSON.stringify(previous) !== JSON.stringify(nextClassification)) {
          await insertRows("change_logs", {
            entity_type: "machine_category",
            entity_id: editingMachine.id,
            previous_value: previous,
            new_value: nextClassification,
            reason: "機種情報の編集",
          }, session);
        }
        setNotice("機種情報を更新しました。");
      } else {
        const [created] = await insertRows<Machine>("machines", values, session);
        if (values.main_category && created) {
          await insertRows("change_logs", {
            entity_type: "machine_category",
            entity_id: created.id,
            previous_value: null,
            new_value: {
              main_category: values.main_category,
              main_reason: values.main_reason,
              public_install_count: values.public_install_count,
              public_activity: values.public_activity,
              install_trend: values.install_trend,
              category_confirmed_on: values.category_confirmed_on,
              classification_source_id: values.classification_source_id,
            },
            reason: "機種登録時の初期分類",
          }, session);
        }
        setNotice("機種を登録しました。");
      }
      setModal(null);
      setEditingMachine(null);
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "機種を保存できませんでした。");
    } finally {
      setLoading(false);
    }
  }

  async function removeMachine(machine: Machine) {
    if (!session || !window.confirm(`「${machine.machine_name}」を削除しますか？関連する仕様・実測記録も削除されます。`)) return;
    setError("");
    try {
      await deleteRows("machines", `id=eq.${machine.id}`, session);
      setNotice("機種を削除しました。");
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "機種を削除できませんでした。");
    }
  }

  async function saveSource(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return;
    const form = new FormData(event.currentTarget);
    const values = {
      source_name: String(form.get("source_name") ?? "").trim(),
      source_url: String(form.get("source_url") ?? "").trim() || null,
      source_type: String(form.get("source_type") ?? "official"),
      acquired_on: String(form.get("acquired_on") ?? "") || null,
      period_start: String(form.get("period_start") ?? "") || null,
      period_end: String(form.get("period_end") ?? "") || null,
      verification_status: String(form.get("verification_status") ?? "未確認"),
      notes: String(form.get("notes") ?? "").trim() || null,
    };
    if (!values.source_name) {
      setError("出典名を入力してください。");
      return;
    }
    try {
      await insertRows("sources", values, session);
      setModal(null);
      setNotice("情報ソースを登録しました。");
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "情報ソースを保存できませんでした。");
    }
  }

  async function saveObservation(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (modal === "specification") {
      await saveSpecification(event);
      return;
    }
    if (!session) return;
    const form = new FormData(event.currentTarget);
    const raw = String(form.get("value") ?? "");
    if (!raw || !Number.isFinite(Number(raw))) {
      setError("数値と単位を入力してください。");
      return;
    }
    const values = {
      machine_id: String(form.get("machine_id") ?? ""),
      source_id: String(form.get("source_id") ?? "") || null,
      metric: String(form.get("metric") ?? "").trim(),
      value: Number(raw),
      unit: String(form.get("unit") ?? "").trim(),
      observed_at: String(form.get("observed_at") ?? today()),
      sample_size: String(form.get("sample_size") ?? "") ? Number(form.get("sample_size")) : null,
      method: String(form.get("method") ?? "").trim() || null,
      notes: String(form.get("notes") ?? "").trim() || null,
    };
    try {
      await insertRows("observations", values, session);
      setModal(null);
      setNotice("出典付きの稼働記録を保存しました。");
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "稼働記録を保存できませんでした。");
    }
  }

  async function saveSpecification(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session) return;
    const form = new FormData(event.currentTarget);
    const sourceId = String(form.get("source_id") ?? "");
    const source = sources.find((item) => item.id === sourceId);
    if (!source) {
      setError("出典を選択してください。");
      return;
    }
    const values = {
      machine_id: String(form.get("machine_id") ?? ""),
      source_id: source.id,
      spec_key: String(form.get("spec_key") ?? "").trim(),
      value_text: String(form.get("value_text") ?? "").trim(),
      unit: String(form.get("unit") ?? "").trim() || null,
      source_type: source.source_type,
      notes: String(form.get("notes") ?? "").trim() || null,
    };
    if (!values.spec_key || !values.value_text) {
      setError("項目名と値を入力してください。");
      return;
    }
    try {
      if (editingSpecification) {
        await updateRows("specifications", `id=eq.${editingSpecification.id}`, values, session);
        setNotice("出典付きスペックを更新しました。");
      } else {
        await insertRows("specifications", values, session);
        setNotice("出典付きスペックを登録しました。");
      }
      setModal(null);
      setEditingSpecification(null);
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "スペックを保存できませんでした。");
    }
  }

  async function deleteSpecification(specification: Specification) {
    if (!session || !window.confirm(`「${specification.spec_key}」の情報を削除しますか？`)) return;
    try {
      await deleteRows("specifications", `id=eq.${specification.id}`, session);
      setNotice("スペック情報を削除しました。");
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "スペック情報を削除できませんでした。");
    }
  }

  async function deleteSource(source: Source) {
    if (!session || !window.confirm(`「${source.source_name}」を削除しますか？`)) return;
    try {
      await deleteRows("sources", `id=eq.${source.id}`, session);
      setNotice("情報ソースを削除しました。");
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "情報ソースを削除できませんでした。");
    }
  }

  async function exportCsv() {
    const headers = ["機種名", "メーカー", "導入日", "タイプ", "稼働状況", "メイン分類", "画像URL"];
    const rows = machines.map((item) => [item.machine_name, item.manufacturer, item.launch_date, item.machine_type, item.operating_status, item.main_category, item.image_url]);
    downloadFile("slot-machines.csv", [headers, ...rows].map((row) => row.map(escapeCsv).join(",")).join("\r\n"), "text/csv;charset=utf-8");
  }

  async function importCsv(file?: File) {
    if (!session || !file) return;
    setError("");
    try {
      const rows = parseCsv(await file.text());
      const headers = rows.shift()?.map((value) => value.trim());
      const required = ["機種名", "メーカー", "導入日", "タイプ", "稼働状況", "メイン分類", "画像URL"];
      if (!headers || !required.every((header) => headers.includes(header))) {
        throw new Error(`CSVには次の列が必要です: ${required.join("、")}`);
      }
      const values = rows.map((row) => Object.fromEntries(headers.map((header, index) => [header, row[index] ?? ""])));
      const known = new Set(machines.map((machine) => machine.machine_name));
      const insert = values.flatMap((row) => {
        const name = String(row["機種名"] ?? "").trim();
        if (!name || known.has(name)) return [];
        known.add(name);
        return [{
          machine_name: String(row["機種名"]).trim(),
          manufacturer: String(row["メーカー"] ?? "").trim() || null,
          launch_date: String(row["導入日"] ?? "").trim() || null,
          machine_type: String(row["タイプ"] ?? "").trim() || null,
          operating_status: String(row["稼働状況"] ?? "稼働中").trim() || "稼働中",
          main_category: String(row["メイン分類"] ?? "").trim() || null,
          image_url: String(row["画像URL"] ?? "").trim() || null,
        }];
      });
      if (insert.length) await insertRows("machines", insert, session);
      setNotice(`${insert.length}件を追加しました（既存機種名の重複はスキップ）。`);
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "CSVを読み込めませんでした。");
    } finally {
      if (csvInput.current) csvInput.current.value = "";
    }
  }

  async function exportBackup() {
    if (!session) return;
    try {
      const [logs, categories, settings] = await Promise.all([
        selectRows("change_logs", session),
        selectRows("machine_categories", session),
        selectRows("user_settings", session),
      ]);
      downloadFile("slot-data-lab-backup.json", JSON.stringify({
        exportedAt: new Date().toISOString(),
        version: 1,
        machines,
        sources,
        specifications,
        observations,
        categories,
        change_logs: logs,
        user_settings: settings,
      }, null, 2), "application/json");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "バックアップを作成できませんでした。");
    }
  }

  async function importBackup(file?: File) {
    if (!session || !file) return;
    if (!window.confirm("バックアップデータを現在のデータへ追加します。既存データは削除されません。続行しますか？")) return;
    try {
      const data = JSON.parse(await file.text()) as Record<string, unknown>;
      const tableMap = [
        ["machine_categories", data.categories],
        ["machines", data.machines],
        ["sources", data.sources],
        ["specifications", data.specifications],
        ["observations", data.observations],
        ["change_logs", data.change_logs],
        ["user_settings", data.user_settings],
      ] as const;
      for (const [table, rows] of tableMap) {
        if (Array.isArray(rows) && rows.length) {
          const withoutUser = rows.map((row) => {
            if (!row || typeof row !== "object") throw new Error("バックアップの形式が正しくありません。");
            const copy = { ...(row as Record<string, unknown>) };
            delete copy.user_id;
            return copy;
          });
          await insertRows(table, withoutUser, session);
        }
      }
      setNotice("バックアップのデータを追加しました。");
      await refresh(session);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "バックアップを復元できませんでした。");
    }
  }

  async function saveCalculation() {
    if (!session) return;
    const next = [...savedCalculations, { name: `計算条件 ${savedCalculations.length + 1}`, values: simulation }];
    try {
      await insertRows("user_settings", { key: "simulator", value: { calculations: next } }, session);
    } catch (reason) {
      if (reason instanceof Error && /duplicate key|unique constraint/i.test(reason.message)) {
        await updateRows("user_settings", "key=eq.simulator", { value: { calculations: next } }, session);
      } else {
        setError(reason instanceof Error ? reason.message : "計算条件を保存できませんでした。");
        return;
      }
    }
    setSavedCalculations(next);
    setNotice("計算条件を保存しました。");
  }

  async function saveBackupPreference(interval: string) {
    if (!session) return;
    try {
      const existing = await selectRows<{ id: string }>("user_settings", session, "select=id&key=eq.backup");
      if (existing.length) {
        await updateRows("user_settings", "key=eq.backup", { value: { interval } }, session);
      } else {
        await insertRows("user_settings", { key: "backup", value: { interval } }, session);
      }
      setBackupInterval(interval);
      setNotice("バックアップ運用の設定を保存しました。設定はスケジュール実行を開始するものではありません。");
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "バックアップ設定を保存できませんでした。");
    }
  }

  const probability = Number(simulation.probability);
  const trials = Number(simulation.trials);
  const spins = Number(simulation.spins);
  const expectedHits = probability > 0 && trials > 0 ? trials / probability : 0;
  const hitProbability = probability > 0 && spins > 0 ? 1 - (1 - 1 / probability) ** spins : 0;
  const distribution = binomialDistribution(trials, probability > 0 ? 1 / probability : 0);
  const sectionName = navigation.find((item) => item.key === active)?.title ?? "ダッシュボード";

  if (!supabaseConfigured) {
    return <SetupScreen />;
  }

  if (!session) {
    return <main className="auth-page"><div className="auth-card"><div className="brand-mark">S<span>DL</span></div><p className="eyebrow">PERSONAL ANALYTICS WORKSPACE</p><h1>データに、根拠を。</h1><p className="auth-copy">SLOT DATA LABへログインして、あなたのデータベースを開きます。</p>{error && <div className="alert error">{error}</div>}<form onSubmit={handleLogin} className="form-stack"><label>メールアドレス<input type="email" autoComplete="email" required value={loginEmail} onChange={(event) => setLoginEmail(event.target.value)} /></label><label>パスワード<input type="password" autoComplete="current-password" required value={loginPassword} onChange={(event) => setLoginPassword(event.target.value)} /></label><button className="primary-button wide" disabled={loading}>{loading ? "確認中..." : "ログイン"}</button></form><p className="auth-foot">アカウント作成はSupabase管理画面から行ってください。</p></div></main>;
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setActive("dashboard"); }}><span className="brand-mark">S<span>DL</span></span><span className="brand-name">SLOT DATA <b>LAB</b><small>PERSONAL ANALYTICS</small></span></a>
        <div className="workspace-label">ワークスペース <span>⌄</span></div>
        {["ワークスペース", "分析", "データ管理"].map((group) => <div className="nav-group" key={group}><p>{group}</p>{navigation.filter((item) => item.group === group).map((item) => <button key={item.key} className={`nav-item ${active === item.key ? "active" : ""}`} onClick={() => { setActive(item.key); setError(""); }}><span>{item.icon}</span>{item.title}{item.key === "machines" && <em>{machines.length}</em>}</button>)}</div>)}
        <div className="sidebar-bottom"><div className="connection"><i /> Supabase接続済み <span>LIVE</span></div><button className="account-button" onClick={async () => { try { await signOut(session); } finally { setSession(null); } }}><span className="avatar">{(session.user.email ?? "U")[0].toUpperCase()}</span><span className="account-email">{session.user.email}<small>個人ワークスペース</small></span><span>↗</span></button></div>
      </aside>
      <main className="main-content">
        <header className="topbar"><div className="breadcrumbs">SLOT DATA LAB <span>/</span> <b>{sectionName}</b></div><div className="top-actions"><span className="date-range">対象期間　2025.12 — 2026.12</span><button className="icon-button" title="データを再読み込み" onClick={() => void refresh(session)}>↻</button><span className="avatar">{(session.user.email ?? "U")[0].toUpperCase()}</span></div></header>
        <div className="page-wrap">
          {error && <div className="alert error"><span>!</span>{error}<button onClick={() => setError("")}>×</button></div>}
          {notice && <div className="toast"><span>✓</span>{notice}</div>}
          {loading && <div className="loading-bar" />}
          {active === "dashboard" && <Dashboard machines={machines} sources={sources} confirmedValues={confirmedValues} monthlyData={monthlyData} onNavigate={setActive} onAdd={() => { setEditingMachine(null); setModal("machine"); }} />}
          {(active === "machines" || active === "main") && <MachinePage mainOnly={active === "main"} machines={filteredMachines} search={search} setSearch={setSearch} onAdd={() => { setEditingMachine(null); setModal("machine"); }} onEdit={(machine) => { setEditingMachine(machine); setModal("machine"); }} onDelete={removeMachine} onExport={exportCsv} onImport={() => csvInput.current?.click()} />}
          {active === "stats" && <StatsPage machines={machines} sources={sources} observations={observations} />}
          {active === "simulator" && <section><PageHeading eyebrow="PROBABILITY LAB" title="確率シミュレーター" description="条件・式・単位を明示して理論確率を計算します。機種の未確認数値は自動で補いません。" /><div className="simulator-grid"><div className="panel simulator-form"><h3>計算条件</h3><label>初当たり確率 <span className="input-with-prefix">1 / <input type="number" min="1" placeholder="例: 399" value={simulation.probability} onChange={(event) => setSimulation({ ...simulation, probability: event.target.value })} /></span></label><small>分母（例：1/399）。根拠のある数値を入力してください。</small><label>試行回数 <input type="number" min="1" placeholder="例: 1000" value={simulation.trials} onChange={(event) => setSimulation({ ...simulation, trials: event.target.value })} /></label><label>天井までの残りゲーム数 <input type="number" min="1" placeholder="例: 1200" value={simulation.spins} onChange={(event) => setSimulation({ ...simulation, spins: event.target.value })} /></label><div className="formula-box"><b>使用式</b><code>到達確率 = 1 − (1 − 1 / p)<sup>n</sup></code><span>p: 入力した分母　/　n: 残りゲーム数</span></div><button className="secondary-button" disabled={!probability || !trials} onClick={() => void saveCalculation()}>条件を保存</button></div><div className="panel results-panel"><h3>計算結果 <span>理論値</span></h3><div className="result-cards"><div><small>平均初当たり回数</small><strong>{expectedHits ? `${formatNumber(expectedHits)} 回` : "—"}</strong><span>試行回数 ÷ 初当たり分母</span></div><div><small>天井到達確率</small><strong>{hitProbability ? `${formatNumber(hitProbability * 100)}%` : "—"}</strong><span>{spins ? `${formatNumber(spins)}G・独立試行を仮定` : "残りゲーム数を入力"}</span></div></div><h4>試行回数に対する当たり回数の分布 <span>最大20試行の理論分布</span></h4>{distribution.length ? <div className="distribution-bars">{distribution.map((item) => <div key={item.hits} title={`${item.hits}回: ${(item.probability * 100).toFixed(2)}%`}><i style={{ height: `${Math.max(3, item.probability * 180)}px` }} /><small>{item.hits}</small></div>)}</div> : <div className="empty-chart">確率と試行回数を入力してください</div>}</div></div><div className="panel saved-conditions"><h3>保存した計算条件</h3>{savedCalculations.length ? savedCalculations.map((item, index) => <div className="saved-row" key={`${item.name}-${index}`}><span>{item.name}</span><span>1/{item.values.probability || "—"}　・　{item.values.trials || "—"}試行</span><button className="text-button" onClick={() => setSimulation(item.values)}>読み込む</button></div>) : <div className="empty-state compact">保存した条件はありません。</div>}</div></section>}
          {active === "sources" && <SourcesPage sources={sources} observations={observations} machines={machines} onAddSource={() => setModal("source")} onAddObservation={() => { if (!machines.length) { setError("先に機種を登録してください。"); return; } if (!sources.length) { setError("先に出典を登録してください。"); return; } setModal("observation"); }} onDelete={deleteSource} />}
          {active === "sources" && <SpecificationsPage specifications={specifications} machines={machines} sources={sources} onAdd={() => { if (!machines.length) { setError("先に機種を登録してください。"); return; } if (!sources.length) { setError("先に出典を登録してください。"); return; } setEditingSpecification(null); setModal("specification"); }} onEdit={(item) => { setEditingSpecification(item); setModal("specification"); }} onDelete={deleteSpecification} />}
          {active === "settings" && <SettingsPage machines={machines} sources={sources} observations={observations} backupInterval={backupInterval} onExportCsv={exportCsv} onBackup={exportBackup} onImportCsv={() => csvInput.current?.click()} onRestore={() => document.getElementById("backup-input")?.click()} onSignOut={async () => { try { await signOut(session); } finally { setSession(null); } }} onSave={saveBackupPreference} />}
        </div>
        <input ref={csvInput} type="file" accept=".csv,text/csv" hidden onChange={(event) => void importCsv(event.target.files?.[0])} />
        <input id="backup-input" type="file" accept=".json,application/json" hidden onChange={(event) => void importBackup(event.target.files?.[0])} />
      </main>
      {modal && <Modal title={modal === "machine" ? editingMachine ? "機種情報を編集" : "機種を登録" : modal === "source" ? "情報ソースを登録" : modal === "specification" ? editingSpecification ? "スペック情報を編集" : "スペック情報を記録" : "稼働データを記録"} onClose={() => { setModal(null); setEditingMachine(null); setEditingSpecification(null); }}><form className="form-stack modal-form" onSubmit={modal === "machine" ? saveMachine : modal === "source" ? saveSource : saveObservation}>
        {modal === "machine" && <><label>機種名 <b>*</b><input name="machine_name" required defaultValue={editingMachine?.machine_name ?? ""} placeholder="機種名を入力" /></label><div className="form-row"><label>メーカー<input name="manufacturer" defaultValue={editingMachine?.manufacturer ?? ""} placeholder="未確認なら空欄" /></label><label>導入日<input name="launch_date" type="date" min="2025-12-01" max="2026-12-31" defaultValue={editingMachine?.launch_date ?? ""} /></label></div><div className="form-row"><label>機種タイプ<input name="machine_type" defaultValue={editingMachine?.machine_type ?? ""} placeholder="例：AT" /></label><label>稼働状況<select name="operating_status" defaultValue={editingMachine?.operating_status ?? "稼働中"}><option>稼働中</option><option>撤去</option><option>導入予定</option><option>未確認</option></select></label></div><label>メイン機種分類<input name="main_category" defaultValue={editingMachine?.main_category ?? ""} placeholder="空欄なら全機種" /></label><label>機種画像URL <span className="muted">(任意)</span><input name="image_url" type="url" defaultValue={editingMachine?.image_url ?? ""} placeholder="https://" /></label><p className="form-note">未確認のスペックは入力せず、情報ソース画面から出典付きで登録してください。</p></>}
        {modal === "machine" && <div className="form-stack classification-fields"><p className="form-note">メイン分類の根拠（未確認の項目は空欄）</p><label>分類の根拠<input name="main_reason" defaultValue={editingMachine?.main_reason ?? ""} placeholder="例：公開設置台数と稼働データ" /></label><div className="form-row"><label>公開設置台数<input name="public_install_count" type="number" min="0" defaultValue={editingMachine?.public_install_count ?? ""} /></label><label>公開稼働データ<input name="public_activity" type="number" step="any" defaultValue={editingMachine?.public_activity ?? ""} /></label></div><label>設置状況の推移<input name="install_trend" defaultValue={editingMachine?.install_trend ?? ""} placeholder="期間と出典を備考に記録" /></label><label>分類根拠の情報ソース<select name="classification_source_id" defaultValue={editingMachine?.classification_source_id ?? ""}><option value="">未登録</option>{sources.map((source) => <option value={source.id} key={source.id}>{sourceNames[source.source_type]} — {source.source_name}</option>)}</select></label><label>分類情報の確認日<input name="category_confirmed_on" type="date" defaultValue={editingMachine?.category_confirmed_on ?? ""} /></label></div>}
        {modal === "source" && <><label>出典名 <b>*</b><input name="source_name" required placeholder="メーカー公式サイト、公開解析ページなど" /></label><label>出典URL<input name="source_url" type="url" placeholder="https://" /></label><div className="form-row"><label>情報の種類<select name="source_type"><option value="official">A — 公式情報</option><option value="analysis">B — 解析情報</option><option value="measured">C — 実測情報</option></select></label><label>確認状況<select name="verification_status"><option>未確認</option><option>確認済み</option><option>要再確認</option></select></label></div><label>取得日<input name="acquired_on" type="date" defaultValue={today()} /></label><div className="form-row"><label>対象期間（開始）<input name="period_start" type="date" /></label><label>対象期間（終了）<input name="period_end" type="date" /></label></div><label>備考<textarea name="notes" rows={3} placeholder="確認方法、掲載箇所など" /></label></>}
        {modal === "observation" && <><label>機種 <b>*</b><select name="machine_id" required>{machines.map((item) => <option value={item.id} key={item.id}>{item.machine_name}</option>)}</select></label><label>出典 <b>*</b><select name="source_id" required defaultValue=""><option value="" disabled>出典を選択</option>{sources.map((item) => <option value={item.id} key={item.id}>{sourceNames[item.source_type]} — {item.source_name}</option>)}</select></label><div className="form-row"><label>指標名<input name="metric" required placeholder="例：設置台数" /></label><label>値<input name="value" type="number" step="any" required placeholder="数値" /></label></div><div className="form-row"><label>単位<input name="unit" required placeholder="台、回、%" /></label><label>調査日<input name="observed_at" type="date" required defaultValue={today()} /></label></div><label>サンプル数<input name="sample_size" type="number" min="0" placeholder="未記録なら空欄" /></label><label>調査方法<input name="method" placeholder="例：公開月次レポートを集計" /></label><label>備考<textarea name="notes" rows={2} /></label></>}
        {modal === "specification" && <><label>機種 <b>*</b><select name="machine_id" required defaultValue={editingSpecification?.machine_id ?? ""}><option value="" disabled>機種を選択</option>{machines.map((item) => <option value={item.id} key={item.id}>{item.machine_name}</option>)}</select></label><label>出典 <b>*</b><select name="source_id" required defaultValue={editingSpecification?.source_id ?? ""}><option value="" disabled>出典を選択</option>{sources.map((item) => <option value={item.id} key={item.id}>{sourceNames[item.source_type]} — {item.source_name}</option>)}</select></label><div className="form-row"><label>スペック項目<input name="spec_key" required defaultValue={editingSpecification?.spec_key ?? ""} placeholder="例：通常時ベース、初当たり確率" /></label><label>値<input name="value_text" required defaultValue={editingSpecification?.value_text ?? ""} placeholder="未確認情報は入力しない" /></label></div><label>単位<input name="unit" defaultValue={editingSpecification?.unit ?? ""} placeholder="G、1/399、枚 など" /></label><label>備考<textarea name="notes" rows={2} defaultValue={editingSpecification?.notes ?? ""} /></label><p className="form-note">選択した出典の情報種別（公式・解析・実測）をそのまま保存します。</p></>}
        <div className="modal-actions"><button type="button" className="secondary-button" onClick={() => { setModal(null); setEditingMachine(null); }}>キャンセル</button><button className="primary-button" disabled={loading}>{loading ? "保存中..." : "保存する"}</button></div>
      </form></Modal>}
    </div>
  );
}

function SetupScreen() {
  return <main className="setup-page"><div className="setup-card"><div className="brand-mark">S<span>DL</span></div><p className="eyebrow">FIRST-TIME SETUP</p><h1>SLOT DATA LAB をセットアップ</h1><p>アプリのデータベース接続情報がありません。無料枠のSupabaseプロジェクトを用意し、SQLスキーマを適用してください。</p><ol><li><b>Supabaseプロジェクトを作成</b><span>Project URLとanon keyを控えます。</span></li><li><b>データベースを作成</b><span><code>supabase/schema.sql</code>をSQL Editorで実行します。</span></li><li><b>環境変数を設定</b><span><code>.env.local</code>にURLとanon keyを設定して再起動します。</span></li><li><b>ログインユーザーを登録</b><span>Supabase Authenticationで個人用アカウントを作成します。</span></li></ol><div className="setup-code">NEXT_PUBLIC_SUPABASE_URL=...<br />NEXT_PUBLIC_SUPABASE_ANON_KEY=...</div><p className="setup-warning">接続前のデータやサンプルは表示しません。実データとして誤認するダミー情報を登録しない設計です。</p></div></main>;
}

function PageHeading({ eyebrow, title, description, action }: { eyebrow: string; title: string; description: string; action?: React.ReactNode }) {
  return <div className="page-heading"><div><p className="eyebrow">{eyebrow}</p><h1>{title}</h1><p>{description}</p></div>{action}</div>;
}

function Dashboard({ machines, sources, confirmedValues, monthlyData, onNavigate, onAdd }: { machines: Machine[]; sources: Source[]; confirmedValues: Observation[]; monthlyData: [string, number][]; onNavigate: (key: PageKey) => void; onAdd: () => void }) {
  const recent = [...machines].sort((a, b) => b.updated_at.localeCompare(a.updated_at)).slice(0, 5);
  return <section><PageHeading eyebrow="YOUR DATA, GROUNDED IN SOURCES" title="ダッシュボード" description="スマスロ情報を整理し、データの根拠と一緒に見渡す。" action={<button className="primary-button" onClick={onAdd}><span>＋</span> 機種を登録</button>} /><div className="dashboard-kpis"><MetricCard label="登録機種" value={String(machines.length)} note="データベース内の全機種" icon="▤" /><MetricCard label="メイン機種" value={String(machines.filter((item) => item.main_category).length)} note="手動で分類された機種" icon="✦" /><MetricCard label="情報ソース" value={String(sources.length)} note="公式・解析・実測を含む" icon="↗" /><MetricCard label="稼働データ" value={String(confirmedValues.length)} note="出典に紐づく記録" icon="⌁" /></div><div className="dashboard-grid"><div className="panel chart-panel"><div className="panel-heading"><div><h2>公開稼働データ</h2><p>登録した観測値の時系列</p></div><button className="text-button" onClick={() => onNavigate("stats")}>統計を見る →</button></div><Chart values={monthlyData.map((item) => item[1])} label="月別観測値" /></div><div className="panel source-panel"><div className="panel-heading"><div><h2>出典内訳</h2><p>種別ごとの登録数</p></div><button className="icon-button" onClick={() => onNavigate("sources")}>↗</button></div>{(["official", "analysis", "measured"] as const).map((kind) => <div className="source-count" key={kind}><span className={`kind-dot ${kind}`} /><span>{sourceNames[kind]}</span><b>{sources.filter((item) => item.source_type === kind).length}</b></div>)}<div className="source-foot">情報源と数値を分離して記録します</div></div></div><div className="panel table-panel"><div className="panel-heading"><div><h2>最近更新した機種</h2><p>データベースの最新状態</p></div><button className="text-button" onClick={() => onNavigate("machines")}>すべて見る →</button></div>{recent.length ? <div className="table-scroll"><table><thead><tr><th>機種</th><th>メーカー</th><th>導入日</th><th>分類</th><th>ステータス</th></tr></thead><tbody>{recent.map((item) => <tr key={item.id}><td><b>{item.machine_name}</b></td><td>{item.manufacturer || "—"}</td><td>{item.launch_date || "—"}</td><td>{item.main_category || "—"}</td><td><span className="status-pill">{item.operating_status}</span></td></tr>)}</tbody></table></div> : <div className="empty-state"><span>▤</span><b>まだ機種が登録されていません</b><p>公式情報や実測値の記録先となる機種を登録しましょう。</p><button className="secondary-button" onClick={onAdd}>最初の機種を登録</button></div>}</div><p className="data-range-note">対象期間：2025年12月1日〜2026年12月31日　·　すべての統計は登録された出典データのみを集計</p></section>;
}

function MachinePage({ mainOnly, machines, search, setSearch, onAdd, onEdit, onDelete, onExport, onImport }: { mainOnly: boolean; machines: Machine[]; search: string; setSearch: (value: string) => void; onAdd: () => void; onEdit: (machine: Machine) => void; onDelete: (machine: Machine) => void; onExport: () => void; onImport: () => void }) {
  const rows = mainOnly ? machines.filter((machine) => machine.main_category) : machines;
  return <section><PageHeading eyebrow={mainOnly ? "CURATED BY YOU" : "YOUR MACHINE DATABASE"} title={mainOnly ? "メイン機種" : "機種一覧"} description={mainOnly ? "分類の根拠を記録しながら、注目機種を手動で管理します。" : "機種情報を検索・登録・編集。確認できていない情報は空欄のまま管理します。"} action={<button className="primary-button" onClick={onAdd}>＋ 機種を登録</button>} /><div className="toolbar"><div className="searchbox"><span>⌕</span><input aria-label="機種を検索" placeholder="機種名、メーカー、タイプで検索..." value={search} onChange={(event) => setSearch(event.target.value)} /><kbd>検索</kbd></div><div className="toolbar-actions"><button className="secondary-button" onClick={onImport}>CSVインポート</button><button className="secondary-button" onClick={onExport}>CSVエクスポート</button></div></div><div className="panel table-panel machine-table"><div className="table-caption"><span>{rows.length} 機種</span><span>対象期間 2025.12 — 2026.12</span></div>{rows.length ? <div className="table-scroll"><table><thead><tr><th>機種名</th><th>メーカー</th><th>導入日</th><th>タイプ</th><th>メイン分類</th><th>稼働状況</th><th><span className="sr-only">操作</span></th></tr></thead><tbody>{rows.map((item) => <tr key={item.id}><td><div className="machine-name-cell">{item.image_url ? <img src={item.image_url} alt="" /> : <span className="machine-avatar">◈</span>}<b>{item.machine_name}</b></div></td><td>{item.manufacturer || "—"}</td><td>{item.launch_date || "—"}</td><td>{item.machine_type || "—"}</td><td>{item.main_category ? <span className="category-pill">{item.main_category}</span> : <span className="muted">未分類</span>}</td><td><span className={`status-pill ${item.operating_status === "稼働中" ? "online" : ""}`}>{item.operating_status}</span></td><td><div className="row-actions"><button title="編集" onClick={() => onEdit(item)}>編集</button><button className="danger-text" title="削除" onClick={() => onDelete(item)}>削除</button></div></td></tr>)}</tbody></table></div> : <div className="empty-state"><span>⌕</span><b>{search ? "検索結果がありません" : mainOnly ? "メイン機種はまだありません" : "機種が登録されていません"}</b><p>{search ? "キーワードを変えてもう一度検索してください。" : "CSVから追加するか、新しい機種を登録してください。"}</p>{!mainOnly && <button className="secondary-button" onClick={onAdd}>機種を登録</button>}</div>}</div></section>;
}

function StatsPage({ machines, sources, observations }: { machines: Machine[]; sources: Source[]; observations: Observation[] }) {
  const [machineId, setMachineId] = useState("all");
  const [compareId, setCompareId] = useState("");
  const [metric, setMetric] = useState("");
  const metricNames = [...new Set(observations.map((item) => item.metric))].sort();
  const filtered = observations.filter((item) =>
    item.metric === metric && (machineId === "all" ? item.machine_id !== compareId : item.machine_id === machineId),
  );
  const comparison = observations.filter((item) =>
    item.metric === metric && compareId && item.machine_id === compareId,
  );
  const values = filtered.map((item) => Number(item.value));
  const avg = values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
  const byMonth = new Map<string, number>();
  for (const item of filtered) {
    const month = item.observed_at.slice(0, 7);
    byMonth.set(month, (byMonth.get(month) ?? 0) + Number(item.value));
  }
  const monthlyData = [...byMonth.entries()].slice(-12);
  return <section><PageHeading eyebrow="OBSERVATION-BASED ANALYTICS" title="稼働統計" description="登録済みの公開データ・実測記録のみを集計します。指標ごとに比較し、データがない期間は補間しません。" /><div className="stats-filter"><label>指標<select value={metric} onChange={(event) => setMetric(event.target.value)}><option value="">指標を選択</option>{metricNames.map((name) => <option key={name}>{name}</option>)}</select></label><label>対象機種<select value={machineId} onChange={(event) => setMachineId(event.target.value)}><option value="all">すべての機種</option>{machines.map((machine) => <option key={machine.id} value={machine.id}>{machine.machine_name}</option>)}</select></label><label>比較機種<select value={compareId} onChange={(event) => setCompareId(event.target.value)}><option value="">比較なし</option>{machines.filter((machine) => machine.id !== machineId).map((machine) => <option key={machine.id} value={machine.id}>{machine.machine_name}</option>)}</select></label><span>対象記録 {filtered.length} 件</span></div><div className="dashboard-kpis stats-kpis"><MetricCard label="登録観測値" value={String(filtered.length)} note={metric || "指標を選択してください"} icon="⌁" /><MetricCard label="平均値" value={values.length ? `${formatNumber(avg)} ${filtered[0]?.unit ?? ""}` : "—"} note={values.length ? `${filtered[0]?.metric} の記録のみ` : "データなし"} icon="∅" /><MetricCard label="登録出典" value={String(sources.length)} note="取得日・対象期間を記録" icon="↗" /><MetricCard label="集計対象機種" value={String(machines.length)} note="登録機種" icon="▤" /></div><div className="dashboard-grid"><div className="panel chart-panel"><div className="panel-heading"><div><h2>機種間比較</h2><p>{metric ? `${metric}・記録日順` : "指標を選択してください"}</p></div></div><CompareChart values={filtered.map((item) => Number(item.value))} compareValues={comparison.map((item) => Number(item.value))} label="機種間観測値比較" /></div><div className="panel chart-panel"><div className="panel-heading"><div><h2>月別推移</h2><p>{metric ? `${metric}の月別合計` : "指標を選択してください"}</p></div></div>{monthlyData.length ? <div className="bar-chart">{monthlyData.map(([month, value]) => <div className="bar-column" key={month}><span>{formatNumber(value)}</span><i style={{ height: `${Math.max(4, value / Math.max(...monthlyData.map((entry) => entry[1]), 1) * 130)}px` }} /><small>{month.slice(5)}月</small></div>)}</div> : <div className="empty-chart">データなし<span>指標と観測データを選択してください</span></div>}</div></div><div className="panel table-panel"><div className="panel-heading"><div><h2>機種別データ一覧</h2><p>出典・単位・サンプル数・調査方法を保持</p></div></div>{filtered.length ? <div className="table-scroll"><table><thead><tr><th>記録日</th><th>機種</th><th>指標</th><th>値</th><th>サンプル数</th><th>調査方法</th><th>出典</th></tr></thead><tbody>{filtered.map((item) => <tr key={item.id}><td>{item.observed_at}</td><td>{machines.find((machine) => machine.id === item.machine_id)?.machine_name ?? "—"}</td><td>{item.metric}</td><td><b>{formatNumber(Number(item.value))} {item.unit}</b></td><td>{item.sample_size ?? "—"}</td><td>{item.method || "—"}</td><td>{sources.find((source) => source.id === item.source_id)?.source_name ?? "—"}</td></tr>)}</tbody></table></div> : <div className="empty-state compact">データなし。指標を選択し、出典付きの観測データを記録してください。</div>}</div></section>;
}

function SourcesPage({ sources, observations, machines, onAddSource, onAddObservation, onDelete }: { sources: Source[]; observations: Observation[]; machines: Machine[]; onAddSource: () => void; onAddObservation: () => void; onDelete: (source: Source) => void }) {
  return <section><PageHeading eyebrow="PROVENANCE FIRST" title="情報ソース管理" description="公式・解析・実測を分けて保存。登録したソースは観測記録の出典として参照できます。" action={<div className="heading-actions"><button className="secondary-button" onClick={onAddObservation}>＋ 観測値を記録</button><button className="primary-button" onClick={onAddSource}>＋ 出典を登録</button></div>} /><div className="source-type-cards">{(["official", "analysis", "measured"] as const).map((kind) => <div className="panel type-card" key={kind}><span className={`type-letter ${kind}`}>{kind === "official" ? "A" : kind === "analysis" ? "B" : "C"}</span><div><b>{sourceNames[kind]}</b><span>{sources.filter((source) => source.source_type === kind).length} 件</span></div><small>{kind === "official" ? "メーカー公式発表・資料" : kind === "analysis" ? "公開されている第三者解析" : "実際に観測・記録したデータ"}</small></div>)}</div><div className="panel table-panel"><div className="panel-heading"><div><h2>登録済み情報ソース</h2><p>取得日・確認状況・対象期間</p></div><span className="count-badge">{sources.length} 件</span></div>{sources.length ? <div className="table-scroll"><table><thead><tr><th>種類</th><th>出典名</th><th>取得日</th><th>対象期間</th><th>確認状況</th><th>参照データ</th><th /></tr></thead><tbody>{sources.map((source) => <tr key={source.id}><td><span className={`kind-tag ${source.source_type}`}>{sourceNames[source.source_type]}</span></td><td><div className="source-name"><b>{source.source_name}</b>{source.source_url && <a href={source.source_url} target="_blank" rel="noreferrer">出典を開く ↗</a>}</div></td><td>{source.acquired_on || "—"}</td><td>{source.period_start || source.period_end ? `${source.period_start || "—"} 〜 ${source.period_end || "—"}` : "—"}</td><td><span className="status-pill">{source.verification_status}</span></td><td>{observations.filter((item) => item.source_id === source.id).length} 件</td><td><button className="danger-text" onClick={() => onDelete(source)}>削除</button></td></tr>)}</tbody></table></div> : <div className="empty-state"><span>↗</span><b>情報ソースはまだありません</b><p>数値を登録する前に、出典名・URL・情報の種類を登録します。</p><button className="secondary-button" onClick={onAddSource}>最初の出典を登録</button></div>}</div><div className="panel callout"><div className="callout-icon">i</div><div><b>データの出どころを明示</b><p>情報ソースの登録だけでは情報を自動取得しません。公開APIが設定されていない情報は、取得したように表示せず手動で記録してください。観測データは必ず登録済み出典に紐づけます。</p></div></div><div className="muted-note">機種数 {machines.length}　・　情報ソースはPostgreSQLに保存されています</div></section>;
}

function SpecificationsPage({ specifications, machines, sources, onAdd, onEdit, onDelete }: { specifications: Specification[]; machines: Machine[]; sources: Source[]; onAdd: () => void; onEdit: (item: Specification) => void; onDelete: (item: Specification) => void }) {
  return <div className="panel table-panel specifications-panel"><div className="panel-heading"><div><h2>機種スペック</h2><p>メーカー公表値・公開解析値を出典ごとに保存</p></div><button className="secondary-button" onClick={onAdd}>＋ スペックを記録</button></div>{specifications.length ? <div className="table-scroll"><table><thead><tr><th>情報種別</th><th>機種</th><th>項目</th><th>値</th><th>出典</th><th>備考</th><th /></tr></thead><tbody>{specifications.map((item) => <tr key={item.id}><td><span className={`kind-tag ${item.source_type}`}>{sourceNames[item.source_type]}</span></td><td>{machines.find((machine) => machine.id === item.machine_id)?.machine_name ?? "—"}</td><td><b>{item.spec_key}</b></td><td>{item.value_text}{item.unit ? ` ${item.unit}` : ""}</td><td>{sources.find((source) => source.id === item.source_id)?.source_name ?? "—"}</td><td>{item.notes || "—"}</td><td><div className="row-actions"><button onClick={() => onEdit(item)}>編集</button><button className="danger-text" onClick={() => onDelete(item)}>削除</button></div></td></tr>)}</tbody></table></div> : <div className="empty-state compact">仕様値は未登録です。未確認情報を推測せず、出典と一緒に記録します。</div>}</div>;
}

function SettingsPage({ machines, sources, observations, backupInterval, onExportCsv, onBackup, onImportCsv, onRestore, onSignOut, onSave }: { machines: Machine[]; sources: Source[]; observations: Observation[]; backupInterval: string; onExportCsv: () => void; onBackup: () => void; onImportCsv: () => void; onRestore: () => void; onSignOut: () => void; onSave: (interval: string) => void }) {
  const [interval, setIntervalValue] = useState(backupInterval);
  useEffect(() => setIntervalValue(backupInterval), [backupInterval]);
  return <section><PageHeading eyebrow="ACCOUNT & DATA CONTROL" title="設定・データ管理" description="個人用アカウント、データの持ち出し、復元を管理します。" /><div className="settings-layout"><div className="settings-main"><div className="panel settings-panel"><div className="panel-heading"><div><h2>ワークスペース</h2><p>個人専用のデータ環境</p></div><span className="connected-badge"><i />接続済み</span></div><div className="setting-row"><div><b>データベース</b><span>Supabase PostgreSQL（ユーザー分離・RLS適用）</span></div><span className="setting-value">接続中</span></div><div className="setting-row"><div><b>認証</b><span>Supabase Auth。未認証アクセスは拒否</span></div><span className="setting-value">有効</span></div><div className="setting-row"><div><b>バックアップ運用の希望</b><span>アプリ内の自動スケジュール実行はありません</span></div><select value={interval} onChange={(event) => setIntervalValue(event.target.value)}><option value="manual">手動</option><option value="daily">毎日（運用メモ）</option><option value="weekly">毎週（運用メモ）</option></select></div><button className="secondary-button" onClick={() => onSave(interval)}>設定を保存</button></div><div className="panel settings-panel"><div className="panel-heading"><div><h2>CSVインポート / エクスポート</h2><p>機種一覧はCSVで移行できます</p></div></div><div className="setting-actions"><button className="secondary-button" onClick={onImportCsv}>CSVをインポート</button><button className="secondary-button" onClick={onExportCsv}>機種CSVをダウンロード</button></div><p className="setting-hint">列形式: 機種名、メーカー、導入日、タイプ、稼働状況、メイン分類、画像URL。重複する機種名は追加しません。</p></div><div className="panel settings-panel"><div className="panel-heading"><div><h2>完全バックアップ</h2><p>機種・出典・仕様・観測・分類履歴・設定をJSONに保存</p></div></div><div className="setting-actions"><button className="primary-button" onClick={onBackup}>↓ バックアップを作成</button><button className="secondary-button" onClick={onRestore}>↑ バックアップから追加復元</button></div><p className="setting-hint">復元は既存データへ追加します。関連IDを含むので、同じバックアップを繰り返し復元すると重複エラーになる場合があります。JSONは安全な場所に保管してください。</p></div></div><aside className="settings-side"><div className="panel summary-panel"><h3>データ概要</h3><div><span>機種</span><b>{machines.length}</b></div><div><span>情報ソース</span><b>{sources.length}</b></div><div><span>観測記録</span><b>{observations.length}</b></div><div><span>確認状況</span><b className="ok-text">運用中</b></div></div><div className="panel danger-panel"><h3>アカウント</h3><p>ログアウトすると、この端末のセッションが破棄されます。</p><button className="secondary-button" onClick={onSignOut}>ログアウト</button></div><div className="privacy-note"><span>◇</span><p>個人専用です。データベースのRow Level Securityにより、各ユーザーのデータは本人のみアクセスできます。</p></div></aside></div></section>;
}

function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose(); }}><div className="modal-card" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div className="modal-heading"><h2 id="modal-title">{title}</h2><button className="icon-button" aria-label="閉じる" onClick={onClose}>×</button></div>{children}</div></div>;
}
