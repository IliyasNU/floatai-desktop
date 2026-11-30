# A small Windows Forms program that the system tests type into, copy from and inspect.
# It reads commands from a file and writes its state to another file. Test use only.
param([string]$Dir)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @'
using System;
using System.Windows.Forms;
public class CopyBox : Control {
    public string Mode = "normal";
    public string CopyText = "copied-by-app";
    public CopyBox() { SetStyle(ControlStyles.Selectable, true); TabStop = true; }
    protected override bool ProcessCmdKey(ref Message msg, Keys keyData) {
        if (keyData == (Keys.Control | Keys.C)) {
            if (Mode == "none") return true;
            Clipboard.SetText(CopyText);
            if (Mode == "late") {
                var t = new Timer { Interval = 400 };
                t.Tick += (s, e) => { t.Stop(); Clipboard.SetText("late-write"); };
                t.Start();
            }
            return true;
        }
        return base.ProcessCmdKey(ref msg, keyData);
    }
    protected override void OnMouseDown(MouseEventArgs e) { Focus(); base.OnMouseDown(e); }
}
'@

$form = New-Object System.Windows.Forms.Form
$form.Text = 'FloatAI test target'
$form.Width = 520; $form.Height = 360
$form.StartPosition = 'Manual'; $form.Left = 80; $form.Top = 80
$form.TopMost = $true

function Add-Box($name, $top, $multi, $password) {
    $tb = New-Object System.Windows.Forms.TextBox
    $tb.Name = $name; $tb.Left = 10; $tb.Top = $top; $tb.Width = 480
    if ($multi) { $tb.Multiline = $true; $tb.Height = 60 }
    if ($password) { $tb.UseSystemPasswordChar = $true }
    $tb.AccessibleName = $name
    $form.Controls.Add($tb)
    return $tb
}
$question = Add-Box 'question' 10 $true $false
$question.Text = 'Question: what is two plus two? Options: 3, 4, 5.'
$answer = Add-Box 'answer' 80 $false $false
$notes = Add-Box 'notes' 110 $true $false
$password = Add-Box 'password' 180 $false $true
$copy = New-Object CopyBox
$copy.Name = 'copybox'; $copy.Left = 10; $copy.Top = 210; $copy.Width = 480; $copy.Height = 30
$copy.BackColor = [System.Drawing.Color]::LightYellow
$form.Controls.Add($copy)
$submit = New-Object System.Windows.Forms.Button
$submit.Text = 'Submit'; $submit.Left = 10; $submit.Top = 250
$form.Controls.Add($submit)
$form.AcceptButton = $submit
$script:submitted = 0
$submit.Add_Click({ $script:submitted++ })

$cmdFile = Join-Path $Dir 'commands.txt'
$stateFile = Join-Path $Dir 'state.json'
$script:done = 0
function Write-State {
    $focused = $form.ActiveControl
    $s = @{
        hwnd = $form.Handle.ToInt64().ToString(); pid = $PID; answer = $answer.Text; notes = $notes.Text; question = $question.Text
        submitted = $script:submitted; focused = $(if ($focused) { $focused.Name } else { '' }); done = $script:done
    }
    $tmp = "$stateFile.tmp"
    [IO.File]::WriteAllText($tmp, ($s | ConvertTo-Json -Compress), [Text.Encoding]::UTF8)
    if ([IO.File]::Exists($stateFile)) { [IO.File]::Replace($tmp, $stateFile, [NullString]::Value); return }
    [IO.File]::Move($tmp, $stateFile)
}

$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 50
$timer.Add_Tick({ try {
    if ([IO.File]::Exists($cmdFile)) {
        $lines = [IO.File]::ReadAllLines($cmdFile, [Text.Encoding]::UTF8)
        [IO.File]::Delete($cmdFile)
        foreach ($line in $lines) {
            $parts = $line.Split(' ', 3)
            switch ($parts[0]) {
                'focus' { $form.Controls[$parts[1]].Focus() | Out-Null }
                'select' { $c = $form.Controls[$parts[1]]; $c.Focus() | Out-Null; $n = $parts[2].Split(' '); $c.Select([int]$n[0], [int]$n[1]) }
                'settext' { $form.Controls[$parts[1]].Text = $(if ($parts.Length -gt 2) { $parts[2] } else { '' }) }
                'copymode' { $copy.Mode = $parts[1] }
                'quit' { $form.Close() }
            }
            $script:done++
        }
    }
    Write-State
} catch { [IO.File]::AppendAllText((Join-Path $Dir 'errors.txt'), $_.ToString() + [Environment]::NewLine) } })
$form.Add_Shown({ $answer.Focus() | Out-Null; $timer.Start(); Write-State })
[System.Windows.Forms.Application]::Run($form)
