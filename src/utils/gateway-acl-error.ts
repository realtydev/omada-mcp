/** A generic controller error has many causes, including a known gateway ACL conversion failure. */
export function explainGatewayAclListError(error: unknown): unknown {
    if (!(error instanceof Error) || !('errorCode' in error) || error.errorCode !== -1) return error;
    return Object.assign(
        new Error(
            `${error.message} One known cause on Omada Controller 6.2.14.11 is a stored gateway ACL rule with no state mode. Check the controller log for an ACL conversion error, and inspect the rules in the controller UI.`,
            { cause: error }
        ),
        { errorCode: error.errorCode }
    );
}
