import { useMutation, useQueryClient, useQuery } from "@tanstack/react-query"
import { CheckCircle2, PlugZap, RefreshCw, Save, XCircle } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"

import { ErrorState, LoadingRows, PageHeader } from "@/components/common/page"
import { LLM_CONFIG_KEY } from "@/components/layout/AppShell"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { api } from "@/lib/api"
import { num } from "@/lib/format"
import type { LLMConfig, LLMTestResult, Provider, RouterModel } from "@/lib/types"

interface ModelsResponse {
  base_url: string
  models: RouterModel[]
}

/** Body for PUT /api/llm/config and POST /api/llm/test: null/absent keeps the saved value, "" clears a key. */
interface ConfigBody {
  provider: Provider
  model: string
  ninerouter_base_url?: string
  ninerouter_api_key?: string
  google_api_key?: string
}

const PROVIDERS: { value: Provider; title: string; text: string }[] = [
  { value: "9router", title: "9router", text: "Router lokal yang kompatibel OpenAI. Banyak model, satu endpoint." },
  { value: "gemini", title: "Google Gemini", text: "Langsung ke Google AI Studio dengan API key Google." },
]

function ModelPicker({
  provider,
  model,
  onChange,
  routerModels,
  geminiModels,
}: {
  provider: Provider
  model: string
  onChange: (m: string) => void
  routerModels: RouterModel[] | undefined
  geminiModels: string[]
}) {
  const options = provider === "9router" ? (routerModels ?? []).map((m) => m.id) : geminiModels
  const inList = options.includes(model)
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="llm-model">Model</Label>
      {options.length > 0 && (
        <Select value={inList ? model : ""} onValueChange={onChange}>
          <SelectTrigger id="llm-model" className="num w-full">
            <SelectValue placeholder={provider === "9router" ? `Pilih dari ${options.length} model` : "Pilih model Gemini"} />
          </SelectTrigger>
          <SelectContent className="max-h-80">
            {provider === "9router"
              ? (routerModels ?? []).map((m) => (
                  <SelectItem key={m.id} value={m.id} className="num">
                    {m.id}
                    {m.context_window ? <span className="ml-2 text-xs text-muted-foreground">{num(m.context_window / 1000)}k</span> : null}
                  </SelectItem>
                ))
              : geminiModels.map((m) => <SelectItem key={m} value={m} className="num">{m}</SelectItem>)}
          </SelectContent>
        </Select>
      )}
      <Input
        value={model}
        onChange={(e) => onChange(e.target.value.trim())}
        placeholder={provider === "9router" ? "provider/model, mis. cc/claude-sonnet-5-5" : "gemini-…"}
        className="num"
        aria-label="ID model (ketik manual)"
      />
      {provider === "9router" && model && !model.includes("/") && (
        <p className="text-xs text-hold">Model 9router berformat provider/model.</p>
      )}
    </div>
  )
}

function SettingsForm({ config }: { config: LLMConfig }) {
  const queryClient = useQueryClient()
  const [provider, setProvider] = useState<Provider>(config.provider)
  const [model, setModel] = useState(config.model)
  const [baseUrl, setBaseUrl] = useState(config.ninerouter_base_url)
  const [routerKey, setRouterKey] = useState("")
  const [clearRouterKey, setClearRouterKey] = useState(false)
  const [googleKey, setGoogleKey] = useState("")
  const [testResult, setTestResult] = useState<LLMTestResult | null>(null)

  const body = (): ConfigBody => ({
    provider,
    model,
    ...(baseUrl !== config.ninerouter_base_url ? { ninerouter_base_url: baseUrl } : {}),
    ...(clearRouterKey ? { ninerouter_api_key: "" } : routerKey ? { ninerouter_api_key: routerKey } : {}),
    ...(googleKey ? { google_api_key: googleKey } : {}),
  })

  const models = useMutation({
    mutationFn: () =>
      api.post<ModelsResponse>("/api/llm/models", {
        ninerouter_base_url: baseUrl,
        ...(clearRouterKey ? { ninerouter_api_key: "" } : routerKey ? { ninerouter_api_key: routerKey } : {}),
      }),
    onSuccess: (d) => toast.success(`${d.models.length} model ditemukan di ${d.base_url}`),
    onError: (e) => toast.error(e.message),
  })

  const test = useMutation({
    mutationFn: () => api.post<LLMTestResult>("/api/llm/test", body()),
    onMutate: () => setTestResult(null),
    onSuccess: setTestResult,
    onError: (e) => toast.error(e.message),
  })

  const save = useMutation({
    mutationFn: () => api.put<LLMConfig>("/api/llm/config", body()),
    onSuccess: (saved) => {
      queryClient.setQueryData(LLM_CONFIG_KEY, saved)
      setRouterKey("")
      setGoogleKey("")
      setClearRouterKey(false)
      toast.success(`Tersimpan ke .env: ${saved.provider} · ${saved.model || "tanpa model"}`)
    },
    onError: (e) => toast.error(e.message),
  })

  const isBusy = models.isPending || test.isPending || save.isPending

  return (
    <form
      className="grid gap-4 lg:grid-cols-3"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate()
      }}
    >
      <Card className="lg:col-span-2">
        <CardHeader>
          <CardTitle>Penyedia AI</CardTitle>
          <CardDescription>Dipakai untuk sentimen, agen analisa, dan ringkasan backdate.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <RadioGroup
            value={provider}
            onValueChange={(v) => {
              setProvider(v as Provider)
              setTestResult(null)
            }}
            className="grid gap-3 sm:grid-cols-2"
          >
            {PROVIDERS.map((p) => (
              <Label
                key={p.value}
                htmlFor={`prov-${p.value}`}
                className="flex cursor-pointer items-start gap-3 rounded-lg border p-4 font-normal has-[[data-state=checked]]:border-primary has-[[data-state=checked]]:bg-muted/40"
              >
                <RadioGroupItem id={`prov-${p.value}`} value={p.value} className="mt-0.5" />
                <span>
                  <span className="block font-medium">{p.title}</span>
                  <span className="text-sm text-muted-foreground">{p.text}</span>
                </span>
              </Label>
            ))}
          </RadioGroup>

          {provider === "9router" ? (
            <div className="grid gap-4">
              <div className="grid gap-1.5">
                <Label htmlFor="nr-url">URL 9router</Label>
                <div className="flex gap-2">
                  <Input id="nr-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value.trim())} className="num" />
                  <Button type="button" variant="outline" onClick={() => models.mutate()} disabled={isBusy || !baseUrl}>
                    <RefreshCw className={models.isPending ? "animate-spin" : ""} /> Muat model
                  </Button>
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="nr-key">API key 9router</Label>
                <Input
                  id="nr-key"
                  type="password"
                  autoComplete="new-password"
                  value={routerKey}
                  onChange={(e) => {
                    setRouterKey(e.target.value.trim())
                    setClearRouterKey(false)
                  }}
                  placeholder={config.ninerouter_api_key_set ? `tersimpan (…${config.ninerouter_api_key_hint}), kosongkan untuk tetap` : "belum diisi"}
                  className="num"
                  disabled={clearRouterKey}
                />
                {config.ninerouter_api_key_set && (
                  <div className="flex items-center gap-2">
                    <Checkbox id="nr-clear" checked={clearRouterKey} onCheckedChange={(v) => setClearRouterKey(v === true)} />
                    <Label htmlFor="nr-clear" className="text-sm font-normal text-muted-foreground">Hapus key yang tersimpan</Label>
                  </div>
                )}
                {!config.ninerouter_api_key_set && (
                  <p className="text-xs text-muted-foreground">Daftar model bisa dimuat tanpa key, tetapi chat ke 9router butuh key.</p>
                )}
              </div>
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="g-key">Google API key</Label>
              <Input
                id="g-key"
                type="password"
                autoComplete="new-password"
                value={googleKey}
                onChange={(e) => setGoogleKey(e.target.value.trim())}
                placeholder={config.google_api_key_set ? "tersimpan, kosongkan untuk tetap" : "belum diisi"}
                className="num"
              />
            </div>
          )}

          <ModelPicker
            provider={provider}
            model={model}
            onChange={(m) => {
              setModel(m)
              setTestResult(null)
            }}
            routerModels={models.data?.models}
            geminiModels={config.gemini_suggested_models}
          />
        </CardContent>
        <CardFooter className="flex flex-wrap gap-2 border-t">
          <Button type="submit" disabled={isBusy || !model}>
            <Save /> {save.isPending ? "Menyimpan…" : "Simpan"}
          </Button>
          <Button type="button" variant="outline" onClick={() => test.mutate()} disabled={isBusy || !model}>
            <PlugZap /> {test.isPending ? "Menguji…" : "Tes koneksi"}
          </Button>
        </CardFooter>
      </Card>

      <div className="space-y-4">
        <Card>
          <CardHeader>
            <CardTitle>Status tersimpan</CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm">
            <div className="flex justify-between"><span className="text-muted-foreground">Provider</span><span>{config.provider}</span></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">Model</span><span className="num truncate">{config.model || "–"}</span></div>
            <div className="flex justify-between">
              <span className="text-muted-foreground">Siap</span>
              <Badge variant="outline" className={config.ready ? "text-gain" : "text-hold"}>{config.ready ? "✓ ya" : "! belum"}</Badge>
            </div>
            <div className="flex justify-between"><span className="text-muted-foreground">Key 9router</span><span>{config.ninerouter_api_key_set ? `…${config.ninerouter_api_key_hint || "ada"}` : "–"}</span></div>
            <div className="flex justify-between"><span className="text-muted-foreground">Key Google</span><span>{config.google_api_key_set ? "ada" : "–"}</span></div>
          </CardContent>
        </Card>

        {testResult && (
          <Alert variant={testResult.ok ? "default" : "destructive"}>
            {testResult.ok ? <CheckCircle2 className="text-gain" /> : <XCircle />}
            <AlertTitle>{testResult.ok ? "Koneksi berhasil" : "Koneksi gagal"}</AlertTitle>
            <AlertDescription>
              <span className="num">{testResult.provider} · {testResult.model}</span>
              {testResult.error && <span className="mt-1 block break-words">{testResult.error}</span>}
            </AlertDescription>
          </Alert>
        )}

        <p className="text-xs text-muted-foreground">
          Disimpan ke file <code className="num">.env</code> di folder proyek. Bisa juga lewat CLI:{" "}
          <code className="num">uv run stockai llm setup</code> atau API <code className="num">PUT /api/llm/config</code>.
        </p>
      </div>
    </form>
  )
}

export function SettingsPage() {
  const { data, isLoading, error } = useQuery({
    queryKey: LLM_CONFIG_KEY,
    queryFn: () => api.get<LLMConfig>("/api/llm/config"),
  })
  return (
    <>
      <PageHeader eyebrow="Sistem" title="Pengaturan AI" description="Pilih 9router atau Gemini, lalu model yang dipakai." />
      {error ? <ErrorState error={error} /> : isLoading || !data ? <LoadingRows rows={6} /> : <SettingsForm config={data} />}
    </>
  )
}
