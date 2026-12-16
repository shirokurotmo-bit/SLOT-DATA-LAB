export type Machine = {
  id: string;
  machine_name: string;
  manufacturer: string | null;
  launch_date: string | null;
  machine_type: string | null;
  operating_status: string;
  main_category: string | null;
  main_reason: string | null;
  public_install_count: number | null;
  public_activity: number | null;
  install_trend: string | null;
  category_confirmed_on: string | null;
  classification_source_id: string | null;
  image_url: string | null;
  created_at: string;
  updated_at: string;
};

export type Source = {
  id: string;
  source_name: string;
  source_url: string | null;
  source_type: "official" | "analysis" | "measured";
  acquired_on: string | null;
  period_start: string | null;
  period_end: string | null;
  verification_status: string;
  notes: string | null;
  created_at: string;
};

export type Observation = {
  id: string;
  machine_id: string;
  source_id: string | null;
  metric: string;
  value: number;
  unit: string;
  observed_at: string;
  sample_size: number | null;
  method: string | null;
  notes: string | null;
  source_type?: Source["source_type"];
};

export type Specification = {
  id: string;
  machine_id: string;
  source_id: string | null;
  spec_key: string;
  value_text: string;
  unit: string | null;
  source_type: Source["source_type"];
  notes: string | null;
  created_at: string;
};
