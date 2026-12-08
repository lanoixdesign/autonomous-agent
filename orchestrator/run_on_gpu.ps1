<#
  Train the local router on a Windows PC with an NVIDIA GPU (e.g. a Shadow PC), in ONE command:

    powershell -ExecutionPolicy Bypass -File orchestrator\run_on_gpu.ps1

  Steps: Python venv -> PyTorch CUDA -> dataset -> QLoRA training -> merge fp16 -> GGUF -> Q4_K_M -> eval.
  Result: orchestrator\out\router-q4_k_m.gguf (about 2 GB). In the app: Settings > Local mini-AI >
  Choose the model > "My own GGUF file", then paste that file's path.

  Options:  -Quick (tiny run to test the pipeline, ~10 min)   -EvalRows 200   -Cuda cu132|cu126
#>
param(
  [switch]$Quick,
  [int]$EvalRows = 200,
  [string]$Cuda = "",
  [string]$Python = "py -3.12"
)
$ErrorActionPreference = "Stop"
$LlamaTag = "b13072"
$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Here

function Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Run($exe, [string[]]$argv) {
  & $exe @argv
  if ($LASTEXITCODE -ne 0) { throw "$exe failed (exit $LASTEXITCODE)" }
}

Step "Checking the GPU"
if (-not (Get-Command nvidia-smi -ErrorAction SilentlyContinue)) { throw "nvidia-smi not found: this script needs an NVIDIA GPU with its driver." }
$smi = (& nvidia-smi) -join "`n"
$cudaVer = 0.0
if ($smi -match "CUDA Version:\s*([0-9]+\.[0-9]+)") { $cudaVer = [double]$Matches[1] }
Write-Host "Driver CUDA version: $cudaVer"
if (-not $Cuda) { if ($cudaVer -ge 13.2) { $Cuda = "cu132" } elseif ($cudaVer -ge 12.6) { $Cuda = "cu126" } else { throw "GPU driver too old (CUDA $cudaVer). Update the NVIDIA driver." } }
$TorchSpec = if ($Cuda -eq "cu132") { "torch==2.15.0" } else { "torch==2.14.1" }

Step "Python virtual environment (.venv)"
if (-not (Test-Path ".venv\Scripts\python.exe")) {
  $py = @($Python.Split(" ", [System.StringSplitOptions]::RemoveEmptyEntries))
  $pre = if ($py.Length -gt 1) { @($py[1..($py.Length - 1)]) } else { @() }
  Run $py[0] ($pre + @("-m", "venv", ".venv"))
}
$Py = Join-Path $Here ".venv\Scripts\python.exe"
Run $Py @("-m", "pip", "install", "--upgrade", "pip")

Step "PyTorch $TorchSpec ($Cuda) + training libraries"
Run $Py @("-m", "pip", "install", $TorchSpec, "--index-url", "https://download.pytorch.org/whl/$Cuda")
Run $Py @("-m", "pip", "install", "-r", "requirements.txt")
Run $Py @("-c", "import torch; assert torch.cuda.is_available(), 'CUDA not available'; print(torch.cuda.get_device_name(0))")

Step "llama.cpp $LlamaTag (converter + quantizer + server for the eval)"
$Llama = Join-Path $Here "tools\llama.cpp-$LlamaTag"
if (-not (Test-Path "$Llama\convert_hf_to_gguf.py")) {
  New-Item -ItemType Directory -Force -Path "tools" | Out-Null
  Invoke-WebRequest "https://github.com/ggml-org/llama.cpp/archive/refs/tags/$LlamaTag.zip" -OutFile "tools\src.zip"
  Expand-Archive "tools\src.zip" -DestinationPath "tools" -Force
  Remove-Item "tools\src.zip"
}
$Bin = Join-Path $Here "tools\llama-bin-$LlamaTag"
if (-not (Test-Path "$Bin\llama-quantize.exe")) {
  Invoke-WebRequest "https://github.com/ggml-org/llama.cpp/releases/download/$LlamaTag/llama-$LlamaTag-bin-win-cpu-x64.zip" -OutFile "tools\bin.zip"
  Expand-Archive "tools\bin.zip" -DestinationPath $Bin -Force
  Remove-Item "tools\bin.zip"
}

Step "Dataset"
if ($Quick) { Run $Py @("generate_dataset.py", "--train", "300", "--test", "60") } else { Run $Py @("generate_dataset.py") }
Run $Py @("stats.py")

Step "QLoRA training"
if ($Quick) { Run $Py @("train.py", "--epochs", "0.2") } else { Run $Py @("train.py") }

Step "Merge fp16 -> GGUF -> Q4_K_M"
Run $Py @("export_gguf.py", "--llama-cpp", $Llama, "--quantize", "$Bin\llama-quantize.exe")

Step "Evaluation with llama-server (same engine as the app)"
$server = Start-Process -FilePath "$Bin\llama-server.exe" -ArgumentList @("-m", "out\router-q4_k_m.gguf", "--host", "127.0.0.1", "--port", "8090", "-c", "4096", "-np", "1", "--jinja", "--no-ui") -PassThru -WindowStyle Hidden
try {
  $ok = $false
  for ($i = 0; $i -lt 120; $i++) {
    try { if ((Invoke-WebRequest "http://127.0.0.1:8090/health" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200) { $ok = $true; break } } catch { }
    Start-Sleep -Seconds 1
  }
  if (-not $ok) { throw "llama-server did not start" }
  Run $Py @("eval.py", "--endpoint", "http://127.0.0.1:8090/v1", "--limit", "$EvalRows", "--out", "out\eval-predictions.jsonl")
} finally {
  Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue
}

Write-Host "`nDone. Your model: $Here\out\router-q4_k_m.gguf" -ForegroundColor Green
Write-Host "In the app: Settings > Local mini-AI > Choose the model > My own GGUF file (paste the path above)."
