---------------------- MODULE PdfBuildCancellation ----------------------
EXTENDS Naturals

CONSTANT AllowRetry
Requests == 1..2
VARIABLES phase, pane, owner, aborted, installation, requestInstallation, generation,
          ticket, lost, clicked, submissions
vars == <<phase, pane, owner, aborted, installation, requestInstallation, generation,
          ticket, lost, clicked, submissions>>

Pending == {i \in Requests : phase[i] \notin {"idle", "started", "dropped"}}
Uninterrupted == Pending \ (lost \cup clicked)

Init ==
    /\ pane \in BOOLEAN
    /\ phase = <<"check", "idle">>
    /\ owner = IF pane THEN 1 ELSE 0
    /\ aborted = {}
    /\ installation = 1
    /\ requestInstallation = <<1, 0>>
    /\ generation = 0
    /\ ticket = <<0, 0>>
    /\ lost = {} /\ clicked = {} /\ submissions = 1

LoseInstallation ==
    /\ installation = 1 /\ Pending # {}
    /\ installation' = 0
    /\ generation' = generation + 1
    /\ lost' = Pending
    /\ aborted' = IF owner # 0 THEN aborted \cup {owner} ELSE aborted
    /\ owner' = 0
    /\ UNCHANGED <<phase, pane, requestInstallation, ticket, clicked, submissions>>

RecoverSamePath ==
    /\ installation = 0
    /\ installation' = 2
    /\ UNCHANGED <<phase, pane, owner, aborted, requestInstallation, generation,
                   ticket, lost, clicked, submissions>>

PressCancel ==
    /\ pane /\ owner # 0
    /\ clicked' = clicked \cup {owner}
    /\ aborted' = aborted \cup {owner}
    /\ owner' = 0
    /\ UNCHANGED submissions
    /\ UNCHANGED <<phase, pane, installation, requestInstallation, generation, ticket, lost>>

RequestAgain ==
    /\ AllowRetry /\ phase[2] = "idle" /\ installation # 0
    /\ 1 \in (lost \cup clicked)
    /\ phase' = [phase EXCEPT ![2] = "check"]
    /\ requestInstallation' = [requestInstallation EXCEPT ![2] = installation]
    /\ owner' = IF pane THEN 2 ELSE 0
    /\ submissions' = submissions + 1
    /\ UNCHANGED <<pane, aborted, installation, generation, ticket, lost, clicked>>

Advance(i, next) ==
    /\ phase' = [phase EXCEPT ![i] = next]
    /\ owner' = IF owner = i /\ next \in {"started", "dropped"} THEN 0 ELSE owner
    /\ ticket' = IF next = "lookup" THEN [ticket EXCEPT ![i] = generation] ELSE ticket
    /\ UNCHANGED <<pane, aborted, installation, requestInstallation, generation, lost, clicked, submissions>>

Current(i) == requestInstallation[i] = installation /\ i \notin aborted

CheckInstallation ==
    \E i \in Requests : phase[i] = "check" /\ Advance(i, IF Current(i) THEN "save" ELSE "dropped")
SaveEditors ==
    \E i \in Requests : phase[i] = "save" /\ Advance(i, IF Current(i) THEN "read" ELSE "dropped")
ReadSources ==
    \E i \in Requests : phase[i] = "read" /\ Advance(i, IF Current(i) THEN "stage" ELSE "dropped")
StageInput ==
    \E i \in Requests : phase[i] = "stage" /\ Advance(i, IF Current(i) THEN "template" ELSE "dropped")
ReadTemplate ==
    \E i \in Requests : phase[i] = "template" /\ Advance(i, IF Current(i) THEN "lookup" ELSE "dropped")
ResolveLauncher ==
    \E i \in Requests : phase[i] = "lookup" /\ Advance(i, IF i \in aborted THEN "dropped" ELSE "mkdir")

PrepareOutputAndStart ==
    \E i \in Requests :
        /\ phase[i] = "mkdir"
        /\ Advance(i, IF ticket[i] = generation /\ i \notin aborted THEN "started" ELSE "dropped")

Done == Pending = {} /\ UNCHANGED vars
Next == LoseInstallation \/ RecoverSamePath \/ PressCancel \/ RequestAgain
        \/ CheckInstallation \/ SaveEditors \/ ReadSources \/ StageInput
        \/ ReadTemplate \/ ResolveLauncher \/ PrepareOutputAndStart \/ Done

NoStartAfterLoss == \A i \in lost : phase[i] # "started"
NoStartAfterCancel == \A i \in clicked : phase[i] # "started"
CancelIsNotBuild == submissions = (IF phase[2] = "idle" THEN 1 ELSE 2)
OwnsPendingRequest == IF pane /\ Uninterrupted # {} THEN Uninterrupted = {owner} ELSE owner = 0
OnlyInterruptedRequestsDrop == \A i \in Requests : phase[i] = "dropped" => i \in (lost \cup clicked)
=============================================================================
