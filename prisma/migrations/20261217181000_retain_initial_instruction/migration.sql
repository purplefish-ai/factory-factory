-- Session deletion cascades through HumanSubmission. Keep the workspace's
-- initial instruction bound and preserve its last known outcome across deletion.
CREATE TRIGGER retain_initial_instruction AFTER UPDATE OF disposition ON HumanSubmission
WHEN NEW.messageId GLOB 'initial-workspace-*'
BEGIN
  UPDATE Workspace
  SET creationMetadata = json_set(creationMetadata, '$.initialInstruction.disposition', NEW.disposition)
  WHERE id = substr(NEW.messageId, length('initial-workspace-') + 1)
    AND json_extract(creationMetadata, '$.initialInstruction.sessionId') = NEW.sessionId
    AND json_extract(creationMetadata, '$.initialInstruction.messageId') = NEW.messageId;
END;
