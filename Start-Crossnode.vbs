Option Explicit
Dim shell, files, root, app, pending, hostEntry, closingMarker, closingFile, assets, title, i
Set shell = CreateObject("WScript.Shell")
Set files = CreateObject("Scripting.FileSystemObject")
root = files.GetParentFolderName(WScript.ScriptFullName)
app = files.BuildPath(root, "dist\native\crossnode-desktop.exe")
pending = files.BuildPath(root, "dist\native\crossnode-desktop.pending.exe")
hostEntry = files.BuildPath(root, "dist\native\workbench-host.mjs")
closingMarker = files.BuildPath(root, ".crossnode\desktop-closing.json")
assets = files.BuildPath(root, "dist\workbench")
title = "Crossnode " & ChrW(&HB7) & " " & ChrW(&H5F00) & ChrW(&H53D1) & ChrW(&H5DE5) & ChrW(&H4F5C) & ChrW(&H53F0)
For i = 1 To 75
  If Not files.FileExists(closingMarker) Then Exit For
  On Error Resume Next
  Set closingFile = files.GetFile(closingMarker)
  If Err.Number <> 0 Then
    Err.Clear
    On Error GoTo 0
    Exit For
  End If
  If Abs(DateDiff("s", Now, closingFile.DateLastModified)) > 25 Then
    On Error GoTo 0
    Exit For
  End If
  On Error GoTo 0
  WScript.Sleep 200
Next
If shell.AppActivate(title) Then WScript.Quit 0
If Not ApplyDesktopUpdate(app, pending) Then
  MsgBox "Close Crossnode completely, then open this shortcut again to finish the update.", 48, "Crossnode"
  WScript.Quit 1
End If
If Not files.FileExists(app) Then
  MsgBox "Crossnode desktop executable was not found: " & app, 16, "Crossnode"
  WScript.Quit 1
End If
If Not files.FileExists(hostEntry) Then
  MsgBox "The current Crossnode host bundle was not found: " & hostEntry, 16, "Crossnode"
  WScript.Quit 1
End If
If Not files.FileExists(files.BuildPath(assets, "index.html")) Then
  MsgBox "The current Crossnode frontend build was not found: " & assets, 16, "Crossnode"
  WScript.Quit 1
End If
shell.CurrentDirectory = root
shell.Environment("PROCESS")("CROSSNODE_WORKBENCH_ASSETS") = assets
shell.Run Chr(34) & app & Chr(34), 1, False
For i = 1 To 100
  WScript.Sleep 200
  If shell.AppActivate(title) Or shell.AppActivate("Crossnode") Then WScript.Quit 0
Next

' Apply only a complete local build. Keep the previous binary for rollback if promotion fails.
Function ApplyDesktopUpdate(appPath, pendingPath)
  Dim previous, hadApp, promotionError, attempt
  ApplyDesktopUpdate = True
  If Not files.FileExists(pendingPath) Then Exit Function
  previous = appPath & ".previous"
  For attempt = 1 To 10
    On Error Resume Next
    If files.FileExists(previous) Then files.DeleteFile previous, True
    If Err.Number = 0 Then
      hadApp = files.FileExists(appPath)
      If hadApp Then files.MoveFile appPath, previous
      If Err.Number = 0 Then
        files.MoveFile pendingPath, appPath
        promotionError = Err.Number
        If promotionError = 0 Then
          On Error GoTo 0
          ApplyDesktopUpdate = True
          Exit Function
        End If
        Err.Clear
        If hadApp And Not files.FileExists(appPath) Then files.MoveFile previous, appPath
      End If
    End If
    Err.Clear
    On Error GoTo 0
    ApplyDesktopUpdate = False
    WScript.Sleep 150
  Next
End Function
