/**
 * Windows PowerShell 5.1: Windows Hello where it is set up, otherwise the
 * window that asks for the password of the account signed in now, checked by
 * signing in with it (and that it is the same account). Prints "confirmed".
 */
export const WINDOWS_CONFIRM_USER = [
  "$ErrorActionPreference = 'Stop'",
  "$Message = $env:ACCORDAGENTS_CONFIRM",
  "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
  "$Verifier = [Windows.Security.Credentials.UI.UserConsentVerifier, Windows.Security.Credentials.UI, ContentType = WindowsRuntime]",
  "$AsTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  "function Wait-For($Operation, $Type) { $Task = $AsTask.MakeGenericMethod($Type).Invoke($null, @($Operation)); $Task.Wait(); $Task.Result }",
  "$Hello = try { Wait-For ($Verifier::CheckAvailabilityAsync()) ([Windows.Security.Credentials.UI.UserConsentVerifierAvailability]) } catch { 'DeviceNotPresent' }",
  "if ($Hello -eq 'Available') {",
  "  if ((Wait-For ($Verifier::RequestVerificationAsync($Message)) ([Windows.Security.Credentials.UI.UserConsentVerificationResult])) -eq 'Verified') { 'confirmed' }",
  "  exit",
  "}",
  "Add-Type -Namespace Accord -Name SignIn -MemberDefinition '[DllImport(\"advapi32.dll\", SetLastError = true, CharSet = CharSet.Unicode)] public static extern bool LogonUser(string user, string domain, string password, int type, int provider, out IntPtr token);'",
  "$Me = [Security.Principal.WindowsIdentity]::GetCurrent()",
  "$Answer = $Host.UI.PromptForCredential('AccordAgents', $Message, $Me.Name, '')",
  "if (-not $Answer) { exit }",
  "$Given = $Answer.GetNetworkCredential()",
  "$Token = [IntPtr]::Zero",
  "if ([Accord.SignIn]::LogonUser($Given.UserName, $Given.Domain, $Given.Password, 3, 0, [ref]$Token)) {",
  "  if ((New-Object Security.Principal.WindowsIdentity $Token).User -eq $Me.User) { 'confirmed' }",
  "}"
].join("\n");
